import { createHash, randomUUID } from 'node:crypto'
import type { MaterialRunKind } from '../../shared/materials'
import { licensing } from './license-session'
import { productionRequest } from './production-cloud'

type CloudMaterialKind = Exclude<MaterialRunKind, 'cost' | 'shot_video'> | 'video_generation' | 'image_generation' | 'asset_polish' | 'speech_to_text'
export type MaterialAsset = { bytes: Buffer; purpose: 'source_text' | 'reference_image' | 'storyboard_frame' | 'source_audio'; mime: string }
export interface MaterialQuote {
  taskId: string
  quoteId: string
  amount: number
  expiresAt: string
}

export const materialHash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const request = <T>(route: string, input?: unknown, key?: string) => licensing.materialCloud<T>(route, { input, key })
const requestFor = (license?: string): typeof request => license
  ? <T>(route: string, input?: unknown, key?: string) => productionRequest<T>(license, route, input, key)
  : request

export async function readStoryboardPrice(): Promise<number> {
  const price = await request<{ amount_per_round: number; unit: string }>('ai-prices/storyboard')
  if (price.unit !== 'cny_micros' || !Number.isSafeInteger(price.amount_per_round) || price.amount_per_round < 0) {
    throw new Error('云端分镜单价无效')
  }
  return price.amount_per_round
}

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) {
    throw new Error('云端材料任务返回了无效标识')
  }
  return value
}

export function grantUrl(value: string): URL {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.hash) {
    throw new Error('云端返回的素材传输地址无效')
  }
  return url
}

async function upload(send: typeof request, taskId: string, asset: MaterialAsset): Promise<string> {
  const sha256 = materialHash(asset.bytes)
  const created = await send<{ asset_id: string }>('uploads', {
    task_id: taskId, purpose: asset.purpose, content_type: asset.mime, sha256, size_bytes: asset.bytes.length, consented: true,
  }, randomUUID())
  const assetId = uuid(created.asset_id)
  const grant = await send<{ url: string; method: string; headers: Record<string, string | string[]> }>(
    `uploads/${assetId}/transfer-grants`, {}, randomUUID(),
  )
  if (grant.method !== 'PUT') throw new Error('云端素材上传方式无效')
  const headers = new Headers()
  for (const [name, values] of Object.entries(grant.headers)) {
    for (const value of Array.isArray(values) ? values : [values]) headers.append(name, value)
  }
  const response = await fetch(grantUrl(grant.url), {
    method: 'PUT', headers, body: Uint8Array.from(asset.bytes), redirect: 'error', signal: AbortSignal.timeout(60000),
  })
  if (!response.ok) throw new Error('素材上传失败，请检查对象存储配置')
  await send(`uploads/${assetId}/completion`, { sha256 }, randomUUID())
  return assetId
}

export async function createMaterialQuote(
  kind: CloudMaterialKind, title: string, duration: number, inputs: MaterialAsset[], input: Record<string, unknown>, license?: string,
): Promise<MaterialQuote> {
  const send = requestFor(license)
  const hash = materialHash(Buffer.from(JSON.stringify([kind, input, inputs.map(({ bytes }) => materialHash(bytes))])))
  const task = await send<{ task_id: string; episodes: { episode_id: string }[] }>('tasks', {
    title: [...title].slice(0, 120).join(''), kind: 'materials', config_hash: hash, config_version: 'materials-v1',
    episodes: [{ input_fingerprint: hash, duration_ms: Math.min(86400000, Math.max(1, Math.round(duration * 1000))) }],
  }, randomUUID())
  const taskId = uuid(task.task_id)
  try {
    const assets: string[] = []
    for (const asset of inputs) assets.push(await upload(send, taskId, asset))
    const quote = await send<{ quote_id: string; amount: number; unit: string; expires_at: string }>(`tasks/${taskId}/ai-quotes`, {
      capability: kind, episode_id: uuid(task.episodes?.[0]?.episode_id), input, asset_ids: assets,
    }, randomUUID())
    if (quote.unit !== 'cny_micros' || !Number.isSafeInteger(quote.amount) || quote.amount < 0 || !Number.isFinite(Date.parse(quote.expires_at))) {
      throw new Error('云端材料报价无效')
    }
    return { taskId, quoteId: uuid(quote.quote_id), amount: quote.amount, expiresAt: quote.expires_at }
  } catch (error) {
    await cancelMaterialTask(send, taskId, randomUUID(), '材料准备失败').catch(() => undefined)
    throw error
  }
}

export async function submitMaterialQuote(quote: MaterialQuote, requestId: string, license?: string): Promise<string> {
  const result = await requestFor(license)<{ job_id: string }>(`tasks/${quote.taskId}/ai-jobs`, {
    quote_id: quote.quoteId, confirmed: true,
  }, requestId)
  return uuid(result.job_id)
}

export async function discardMaterialQuote(quote: MaterialQuote, id: string, license?: string, reason = '本批材料准备失败'): Promise<void> {
  await cancelMaterialTask(requestFor(license), quote.taskId, id, reason)
}

async function cancelMaterialTask(send: typeof request, taskId: string, key: string, reason: string): Promise<void> {
  const task = await send<{ revision: number }>(`tasks/${taskId}`)
  await send(`tasks/${taskId}/cancellations`, { reason, revision: task.revision }, key)
}

export async function readMaterialJob(jobId: string, download = true, maxBytes = 20 * 1024 * 1024, license?: string): Promise<{
  state: string; artifact?: Buffer; diagnostic?: string; settledAmount?: number;
}> {
  const send = requestFor(license)
  const job = await send<{ state: string; unit: string; settled_amount?: number; attempts?: { last_error?: string }[] }>(`ai-jobs/${uuid(jobId)}`)
  const settledAmount = job.unit === 'cny_micros' && job.settled_amount != null && Number.isSafeInteger(job.settled_amount) && job.settled_amount >= 0
    ? job.settled_amount : undefined
  if (!download || job.state !== 'succeeded') return { state: job.state, diagnostic: job.attempts?.[0]?.last_error, settledAmount }
  const grant = await send<{ url: string; method: string; size_bytes: number; sha256: string }>(
    `artifacts/${jobId}/download-grants`, {}, randomUUID(),
  )
  if (grant.method !== 'GET' || !Number.isSafeInteger(grant.size_bytes) || grant.size_bytes <= 0 || grant.size_bytes > maxBytes) {
    throw new Error('云端材料大小或下载方式异常')
  }
  const response = await fetch(grantUrl(grant.url), { redirect: 'error', signal: AbortSignal.timeout(60000) })
  if (!response.ok || !response.body) throw new Error('云端材料下载失败')
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > grant.size_bytes) throw new Error('下载文件超出云端声明大小')
    chunks.push(chunk)
  }
  const artifact = Buffer.concat(chunks)
  if (bytes !== grant.size_bytes || materialHash(artifact) !== grant.sha256) throw new Error('下载文件未通过完整性校验')
  return { state: 'succeeded', artifact, settledAmount }
}
