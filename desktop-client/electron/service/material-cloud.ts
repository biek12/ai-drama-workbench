import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, openAsBlob } from 'node:fs'
import { rm } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import type { MaterialRunKind } from '../../shared/materials'
import { licensing } from './license-session'
import { productionRequest } from './production-cloud'
import { downloadMediaKitArchive, type MediaKitGrant } from './mediakit-download'
import { CloudError } from './cloud'
import { readBatchedMaterialStatus, type MaterialStatus } from './material-status'

type CloudMaterialKind = Exclude<MaterialRunKind, 'cost' | 'shot_video'> | 'video_generation' | 'image_generation' | 'asset_polish' | 'speech_to_text' | 'drama_analysis'
export type MaterialAsset =
  | { bytes: Buffer; purpose: 'source_text' | 'reference_image' | 'storyboard_frame' | 'source_audio'; mime: string }
  | { file: string; sha256: string; size: number; purpose: 'source_video'; mime: 'video/mp4' | 'video/quicktime'; assertCurrent: () => Promise<void> }
type SourceFingerprint = { sha256: string; size_bytes: number; content_type: string }
type RegisteredAsset = Partial<SourceFingerprint> & { asset_id: string; state?: string }
export interface MaterialQuote {
  taskId: string
  quoteId: string
  amount: number
  expiresAt: string
}
export type DramaSourcePhase = 'matching' | 'uploading'
/** A second task in this desktop waits for the first copy to be verified before asking for its own grant. */
const sourceUploads = new Map<string, Promise<void>>()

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

async function upload(send: typeof request, taskId: string, asset: MaterialAsset, onSourcePhase?: (phase: DramaSourcePhase) => void): Promise<string> {
  const [sha256, size] = 'file' in asset ? [asset.sha256, asset.size] : [materialHash(asset.bytes), asset.bytes.length]
  if ('file' in asset) await asset.assertCurrent()
  const created = await send<RegisteredAsset>('uploads', {
    task_id: taskId, purpose: asset.purpose, content_type: asset.mime, sha256, size_bytes: size, consented: true,
  }, randomUUID())
  const assetId = uuid(created.asset_id)
  if ('file' in asset) {
    assertSourceFingerprint(asset, created)
    if (created.state === 'ready') return assetId
    if (created.state !== 'pending') throw new Error('服务端返回的原片上传状态无效')
  }
  const grant = await send<{ url: string; method: string; size_bytes: number; headers: Record<string, string | string[]>; delivery?: 'verified_drama_sample' }>(
    `uploads/${assetId}/transfer-grants`, {}, randomUUID(),
  )
  if (grant.method !== 'PUT') throw new Error('云端素材上传方式无效')
  const headers = new Headers()
  for (const [name, values] of Object.entries(grant.headers)) {
    for (const value of Array.isArray(values) ? values : [values]) headers.append(name, value)
  }
  const body = 'file' in asset ? await openAsBlob(asset.file, { type: asset.mime }) : Uint8Array.from(asset.bytes)
  if ('file' in asset) await asset.assertCurrent()
  if ('file' in asset && (body as Blob).size !== size || grant.size_bytes !== size) throw new Error('素材大小与上传凭证不一致')
  const target = grantUrl(grant.url)
  const localSample = grant.delivery === 'verified_drama_sample' && target.pathname === '/api/v1/file-transfer'
  if ('file' in asset && !localSample && (target.protocol !== 'https:' || target.pathname === '/api/v1/file-transfer')) {
    throw new Error('剧情解析原片需要直传私有对象存储')
  }
  if ('file' in asset) onSourcePhase?.('uploading')
  const response = await fetch(target, {
    method: 'PUT', headers, body, redirect: 'error', signal: AbortSignal.timeout('file' in asset ? 30 * 60_000 : 60_000),
  })
  if (!response.ok) throw new Error('素材上传失败，请检查对象存储配置')
  const verified = await send<RegisteredAsset>(`uploads/${assetId}/completion`, { sha256 }, randomUUID())
  if ('file' in asset) {
    assertSourceFingerprint(asset, verified)
    if (verified.asset_id !== assetId || verified.state !== 'ready') throw new Error('服务端尚未完成原片上传校验')
  }
  return assetId
}

function assertSourceFingerprint(source: Extract<MaterialAsset, { purpose: 'source_video' }>, remote: Partial<SourceFingerprint>) {
  if (!remote.sha256 || !remote.size_bytes || !remote.content_type) throw new Error('服务端未返回完整的原片校验信息，请更新服务端后重试')
  if (remote.sha256 !== source.sha256 || remote.size_bytes !== source.size || remote.content_type !== source.mime) {
    throw new Error('本地原片与服务端登记的文件不一致，请重新扫描原片')
  }
}

async function uploadForTask(send: typeof request, taskId: string, asset: MaterialAsset, license?: string,
  onSourcePhase?: (phase: DramaSourcePhase) => void) {
  if (!('file' in asset)) return upload(send, taskId, asset)
  const key = JSON.stringify([license, asset.sha256, asset.size, asset.mime])
  const uploadTask = (sourceUploads.get(key) ?? Promise.resolve()).then(() => upload(send, taskId, asset, onSourcePhase))
  const waiting = uploadTask.then(() => undefined, () => undefined)
  sourceUploads.set(key, waiting)
  try {
    return await uploadTask
  } finally {
    if (sourceUploads.get(key) === waiting) sourceUploads.delete(key)
  }
}

export async function createMaterialQuote(
  kind: CloudMaterialKind, title: string, duration: number, inputs: MaterialAsset[], input: Record<string, unknown>, license?: string,
  onSourcePhase?: (phase: DramaSourcePhase) => void,
): Promise<MaterialQuote> {
  const send = requestFor(license)
  const [firstInput] = inputs
  const source = kind === 'drama_analysis' && inputs.length === 1 && firstInput && 'file' in firstInput ? firstInput : undefined
  if (kind === 'drama_analysis' && !source) throw new Error('缺少已在本地校验的分集原片')
  await source?.assertCurrent()
  const digests = inputs.map((asset) => 'file' in asset ? asset.sha256 : materialHash(asset.bytes))
  const hash = materialHash(Buffer.from(JSON.stringify([kind, input, digests])))
  const task = await send<{ task_id: string; episodes: { episode_id: string; input_fingerprint?: string; source_size_bytes?: number; source_content_type?: string }[] }>('tasks', {
    title: [...title].slice(0, 120).join(''), kind: 'materials', config_hash: hash, config_version: source ? 'materials-drama-v2' : 'materials-v1',
    episodes: [{ input_fingerprint: source?.sha256 ?? hash, duration_ms: Math.min(86400000, Math.max(1, Math.round(duration * 1000))),
      ...(source && { source_size_bytes: source.size, source_content_type: source.mime }) }],
  }, randomUUID())
  const taskId = uuid(task.task_id)
  try {
    const episode = task.episodes?.[0]
    const episodeId = uuid(episode?.episode_id)
    const getQuote = (assetIds: string[], fingerprint?: SourceFingerprint) =>
      send<{ quote_id: string; amount: number; unit: string; expires_at: string }>(`tasks/${taskId}/ai-quotes`, {
        capability: kind, episode_id: episodeId, input, asset_ids: assetIds, drama_source: fingerprint,
      }, randomUUID())
    let quote: Awaited<ReturnType<typeof getQuote>> | undefined
    if (source) {
      assertSourceFingerprint(source, { sha256: episode?.input_fingerprint, size_bytes: episode?.source_size_bytes, content_type: episode?.source_content_type })
      await source.assertCurrent()
      onSourcePhase?.('matching')
      try {
        quote = await getQuote([], { sha256: source.sha256, size_bytes: source.size, content_type: source.mime })
      } catch (cause) {
        if (!(cause instanceof CloudError) || cause.code !== 'DRAMA_SOURCE_UPLOAD_REQUIRED') throw cause
      }
    }
    if (!quote) {
      const assets: string[] = []
      for (const asset of inputs) assets.push(await uploadForTask(send, taskId, asset, license, onSourcePhase))
      quote = await getQuote(assets)
    }
    await source?.assertCurrent()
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

export function resumeMaterialObservation(jobId: string, license: string) {
  return requestFor(license)(`ai-jobs/${uuid(jobId)}/resume-observation`, {}, randomUUID())
}

/** Each transfer holds one slot from grant request through completion or failure. */
const materialTransfers: (() => void)[] = []
let activeMaterialTransfers = 0

async function withMaterialTransfer<T>(work: () => Promise<T>, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (activeMaterialTransfers >= 3) await new Promise<void>((resume) => materialTransfers.push(resume))
  else activeMaterialTransfers++
  try {
    signal?.throwIfAborted()
    return await work()
  } finally {
    const next = materialTransfers.shift()
    if (next) next()
    else activeMaterialTransfers--
  }
}

interface MaterialJobResult {
  state: string; artifact?: Buffer; savedFile?: string; diagnostic?: string; settledAmount?: number; nextCheckAt?: number
  providerState?: string; cachedResult?: boolean
}

export async function readMaterialJob(jobId: string, download = true, maxBytes = 20 * 1024 * 1024, license?: string, destination?: string,
  signal?: AbortSignal, onDownload?: () => void): Promise<MaterialJobResult> {
  const send = requestFor(license)
  const id = uuid(jobId)
  const job = destination && license
    ? await readBatchedMaterialStatus(license, id)
    : await readSingleMaterialStatus(send, id)
  const settledAmount = job.unit === 'cny_micros' && job.settled_amount != null && Number.isSafeInteger(job.settled_amount) && job.settled_amount >= 0
    ? job.settled_amount : undefined
  const nextCheckAt = Date.parse(job.next_check_at ?? '')
  if (!download || job.state !== 'succeeded') return { state: job.state, diagnostic: job.last_error, settledAmount, nextCheckAt,
    providerState: job.provider_state, cachedResult: job.cached_result }
  onDownload?.()
  const transfer = () => downloadMaterialResult(send, jobId, maxBytes, settledAmount, destination, signal)
  return destination ? withMaterialTransfer(transfer, signal) : transfer()
}

async function readSingleMaterialStatus(send: typeof request, id: string): Promise<MaterialStatus> {
  const { attempts, ...job } = await send<MaterialStatus & { attempts?: Pick<MaterialStatus, 'last_error' | 'next_check_at' | 'provider_state'>[] }>(`ai-jobs/${id}`)
  return { ...job, ...attempts?.[0] }
}

async function downloadMaterialResult(send: typeof request, jobId: string, maxBytes: number, settledAmount?: number, destination?: string,
  signal?: AbortSignal): Promise<MaterialJobResult> {
  let grant: { delivery?: undefined; url: string; method: string; size_bytes: number; sha256: string } | MediaKitGrant
  try {
    grant = await send(`artifacts/${jobId}/download-grants`, {}, randomUUID())
  } catch (error) {
    if (error instanceof CloudError && error.code === 'DRAMA_RESULT_EXPIRED') return { state: 'result_expired', settledAmount }
    throw error
  }
  if (grant.delivery === 'mediakit' && destination) {
    await downloadMediaKitArchive(grant, destination, maxBytes, signal)
    return { state: 'succeeded', savedFile: destination, settledAmount }
  }
  if (grant.delivery === 'mediakit') throw new Error('当前下载方式无法接收火山剧情解析包')
  if (grant.method !== 'GET' || !Number.isSafeInteger(grant.size_bytes) || grant.size_bytes <= 0 || grant.size_bytes > maxBytes) {
    throw new Error('云端材料大小或下载方式异常')
  }
  const timeout = AbortSignal.timeout(destination ? 15 * 60_000 : 60_000)
  const response = await fetch(grantUrl(grant.url), { redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout })
  if (!response.ok || !response.body) throw new Error('云端材料下载失败')
  if (destination) {
    const digest = createHash('sha256')
    let bytes = 0
    try {
      const stream = response.body
      await pipeline(async function* () {
        for await (const chunk of stream) {
          bytes += chunk.length
          if (bytes > grant.size_bytes) throw new Error('下载文件超出云端声明大小')
          digest.update(chunk)
          yield chunk
        }
      }, createWriteStream(destination, { flags: 'wx' }))
      if (bytes !== grant.size_bytes || digest.digest('hex') !== grant.sha256) throw new Error('下载文件未通过完整性校验')
    } catch (error) {
      await rm(destination, { force: true })
      throw error
    }
    return { state: 'succeeded', savedFile: destination, settledAmount }
  }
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
