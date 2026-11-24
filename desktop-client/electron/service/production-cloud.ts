import { createPublicKey, randomUUID, verify } from 'node:crypto'
import type { Authorization } from '../../shared/licensing'
import type { ProductionKind } from '../../shared/production'
import { CloudError } from './cloud'
import { licensing } from './license-session'

export interface CloudTask {
  task_id: string
  episodes: { episode_id: string; number: number; input_fingerprint: string }[]
}

interface Lease {
  lease_id: string
  generation_id: string
  permit: string
  verify_key: string
  expires_at: string
}

export const cloudId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export async function productionRequest<T>(licenseID: string, resource: string, input?: unknown, key: string = randomUUID()): Promise<T> {
  const send = () => licensing.productionCloud<T>(licenseID, resource, { input, key: input === undefined ? undefined : key })
  try {
    return await send()
  } catch (error) {
    if (!(error instanceof CloudError) || error.code !== 'NETWORK_ERROR') throw error
    return send()
  }
}

export async function createProductionTask(licenseID: string, kind: ProductionKind, title: string, hash: string,
  episodes: { input_fingerprint: string; duration_ms: number }[]) {
  const task = await productionRequest<CloudTask>(licenseID, 'tasks', {
    title, kind, config_hash: hash, config_version: `${kind}-v1`, episodes,
  })
  if (!cloudId.test(task.task_id) || task.episodes?.length !== episodes.length || task.episodes.some((episode, index) =>
    !cloudId.test(episode.episode_id) || episode.number !== index + 1 || episode.input_fingerprint !== episodes[index]?.input_fingerprint)) {
    throw new Error('工作台服务返回了无效的分集任务')
  }
  return task
}

function validatePermit(lease: Lease, claims: Record<string, string>): number {
  const [payload, signature, extra] = lease.permit.split('.')
  const raw = Buffer.from(lease.verify_key, 'base64url')
  const pinned = process.env.DRAMA_DESKTOP_EXECUTION_PUBLIC_KEY?.trim()
  if (!cloudId.test(lease.lease_id) || !cloudId.test(lease.generation_id) || !payload || !signature || extra || raw.length !== 32 ||
      (pinned && pinned !== lease.verify_key)) throw new Error('执行许可格式无效')
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: lease.verify_key }, format: 'jwk' })
  if (!verify(null, Buffer.from('production-lease:v1.' + payload), key, Buffer.from(signature, 'base64url'))) throw new Error('执行许可签名无效')
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, string>
  const expires = Date.parse(lease.expires_at)
  if (!(expires > Date.now()) || data.expires_at !== lease.expires_at || data.lease_id !== lease.lease_id || data.generation_id !== lease.generation_id ||
      Object.entries(claims).some(([name, value]) => data[name] !== value)) throw new Error('执行许可与当前任务不匹配或已过期')
  return expires
}

export async function issueEpisodePermit(auth: Authorization, kind: ProductionKind, taskId: string,
  episode: CloudTask['episodes'][number], hash: string, batchSignal: AbortSignal) {
  const licenseID = auth.license.license_id
  const input = { episode_id: episode.episode_id, input_fingerprint: episode.input_fingerprint, stage: kind, config_hash: hash }
  const initial = await productionRequest<Lease>(licenseID, `tasks/${taskId}/execution-leases`, input)
  const { lease_id, generation_id } = initial
  const claims = { ...input, task_id: taskId, license_id: licenseID, device_id: auth.device.device_id }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  let deadline: ReturnType<typeof setTimeout>
  let stopped = false
  let renewing: Promise<void> | undefined
  const signal = AbortSignal.any([batchSignal, controller.signal])

  function schedule(lease: Lease) {
    const expires = validatePermit(lease, claims)
    if (lease.lease_id !== lease_id || lease.generation_id !== generation_id) throw new Error('续约许可不属于当前分集')
    clearTimeout(deadline)
    deadline = setTimeout(() => controller.abort(new Error('分集执行许可已过期')), expires - Date.now())
    timer = setTimeout(() => {
      if (signal.aborted || stopped) return
      renewing = productionRequest<Lease>(licenseID, `execution-leases/${lease_id}/renewals`, { generation_id }).then((next) => {
        if (!stopped) schedule(next)
      }).catch((error: unknown) => { if (!stopped) controller.abort(error) })
    }, Math.max(0, expires - Date.now() - 120_000))
  }
  schedule(initial)
  return {
    signal,
    async finish(artifact?: { sha256: string; bytes: number }) {
      stopped = true
      clearTimeout(timer)
      clearTimeout(deadline)
      await renewing
      await productionRequest(licenseID, `execution-leases/${lease_id}/events`, {
        generation_id, events: [{ event_id: randomUUID(), local_seq: 1, stage: kind, state: artifact ? 'succeeded' : 'failed',
          ...(artifact ? { artifact_sha256: artifact.sha256, artifact_bytes: artifact.bytes } : {}) }],
      })
    },
  }
}

export async function cancelIncompleteTask(licenseID: string, taskId: string) {
  const task = await productionRequest<{ revision: number; state: string }>(licenseID, `tasks/${taskId}`)
  if (task.state === 'waiting' || task.state === 'running') {
    await productionRequest(licenseID, `tasks/${taskId}/cancellations`, { reason: '本机分集未能完成上报', revision: task.revision })
  }
}
