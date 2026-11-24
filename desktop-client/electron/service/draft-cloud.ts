import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream, openAsBlob } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import type { DraftCloudCapability, DraftCloudQuote, DraftCloudSelection } from '../../shared/production'
import { grantUrl } from './material-cloud'
import { cloudId, productionRequest } from './production-cloud'
import type { CloudTask } from './production-cloud'
import { decodeVideo, fileDigest, mediaTool, probeVideo } from './production-media'
import type { SourceVideo } from './transcode'

type JobQuote = {
  quote_id: string; expires_at: string; amount: number; unit: 'cny_micros'
}

export interface DraftCloudJob {
  capability: DraftCloudCapability
  assetId: string
  episodeId: string
  key: string
  quote?: JobQuote
  jobId?: string
  issue?: string
}

type UploadGrant = { url: string; method: string; size_bytes: number; headers: Record<string, string[]> }

async function upload(licenseId: string, taskId: string, file: string, digest: { sha256: string; bytes: number },
  purpose: 'source_video' | 'source_audio', mime: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const { asset_id } = await productionRequest<{ asset_id: string }>(licenseId, 'uploads', {
    task_id: taskId, purpose, content_type: mime, sha256: digest.sha256, size_bytes: digest.bytes, consented: true,
  })
  if (!cloudId.test(asset_id)) throw new Error('云端返回了无效的上传编号')
  const grant = await productionRequest<UploadGrant>(licenseId, `uploads/${asset_id}/transfer-grants`, {})
  if (grant.method !== 'PUT' || grant.size_bytes !== digest.bytes) throw new Error('云端返回的上传凭证无效')
  const headers = new Headers()
  for (const [name, values] of Object.entries(grant.headers)) for (const value of values) headers.append(name, value)
  const body = await openAsBlob(file, { type: mime })
  if (body.size !== digest.bytes) throw new Error('上传前素材大小发生变化，请重新扫描')
  const response = await fetch(grantUrl(grant.url), { method: 'PUT', headers, body, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(240_000)]) })
  if (!response.ok) throw new Error(`素材上传失败（HTTP ${response.status}）`)
  await productionRequest(licenseId, `uploads/${asset_id}/completion`, { sha256: digest.sha256 })
  return asset_id
}

export async function prepareDraftAssets(licenseId: string, task: CloudTask, index: number, source: SourceVideo,
  options: Pick<DraftCloudSelection, 'deepProcessing' | 'speechToText'>, signal: AbortSignal) {
  const jobs: DraftCloudJob[] = []
  const episode = task.episodes[index]!
  const add = (capability: DraftCloudCapability, assetId: string) => jobs.push({
    capability, episodeId: episode.episode_id, assetId, key: randomUUID(),
  })
  if (options.deepProcessing) {
    const mime = new Map([['.mp4', 'video/mp4'], ['.mov', 'video/quicktime'], ['.webm', 'video/webm']]).get(path.extname(source.file).toLowerCase())
    if (!mime) throw new Error(`${source.name} 的云端去字幕目前接受 MP4、MOV、WebM 成片`)
    add('erase', await upload(licenseId, task.task_id, source.file, source, 'source_video', mime, signal))
  }
  if (options.speechToText && source.audio) {
    const temp = await mkdtemp(path.join(os.tmpdir(), 'workbench-draft-audio-'))
    try {
      const audio = path.join(temp, 'speech.mp3')
      await mediaTool('ffmpeg', ['-v', 'error', '-xerror', '-nostdin', '-i', source.file, '-map', '0:a:0', '-ac', '1', '-ar', '16000',
        '-c:a', 'libmp3lame', '-b:a', '48k', audio], 300_000, { signal })
      add('speech_to_text', await upload(licenseId, task.task_id, audio, await fileDigest(audio, signal), 'source_audio', 'audio/mpeg', signal))
    } finally {
      await rm(temp, { recursive: true, force: true }).catch(() => undefined)
    }
  }
  return jobs
}

export async function quoteDraftJob(licenseId: string, taskId: string, job: DraftCloudJob) {
  const quote = await productionRequest<JobQuote>(licenseId, `tasks/${taskId}/ai-quotes`, {
    capability: job.capability, episode_id: job.episodeId, input: { workflow: 'draft' }, asset_ids: [job.assetId],
  })
  if (!cloudId.test(quote.quote_id) || !Number.isSafeInteger(quote.amount) || quote.amount < 0 ||
      quote.unit !== 'cny_micros' || !(Date.parse(quote.expires_at) > Date.now())) {
    throw new Error('云端草稿报价无效')
  }
  job.quote = quote
}

export function summarizeDraftQuotes(jobs: DraftCloudJob[]): DraftCloudQuote {
  const lines = new Map<DraftCloudCapability, DraftCloudQuote['lines'][number]>()
  let expires = Infinity
  for (const { quote, capability } of jobs) {
    if (!quote) throw new Error('部分云端作业缺少报价')
    expires = Math.min(expires, Date.parse(quote.expires_at))
    const line = lines.get(capability) ?? { capability, count: 0, amount: 0, unit: quote.unit }
    line.count++
    line.amount += quote.amount
    lines.set(capability, line)
  }
  if (!lines.size) throw new Error('所选分集没有可识别的音轨')
  return { id: randomUUID(), lines: [...lines.values()], expiresAt: new Date(expires).toISOString() }
}

export async function submitDraftJob(licenseId: string, taskId: string, job: DraftCloudJob) {
  const { quote } = job
  if (!quote) throw new Error('请重新获取草稿报价')
  const result = await productionRequest<{ job_id: string }>(licenseId, `tasks/${taskId}/ai-jobs`, {
    quote_id: quote.quote_id, confirmed: true,
  }, job.key)
  if (!cloudId.test(result.job_id)) throw new Error('云端作业编号无效')
  job.jobId = result.job_id
}

async function downloadJob(licenseId: string, jobId: string, destination: string, limit: number, signal: AbortSignal) {
  const grant = await productionRequest<{ url: string; method: string; size_bytes: number; sha256: string }>(licenseId, `artifacts/${jobId}/download-grants`, {})
  if (grant.method !== 'GET' || !Number.isSafeInteger(grant.size_bytes) || grant.size_bytes <= 0 || grant.size_bytes > limit ||
      !/^[a-f0-9]{64}$/.test(grant.sha256)) throw new Error('云端成果的下载凭证无效')
  const response = await fetch(grantUrl(grant.url), { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]) })
  if (!response.ok || !response.body) throw new Error('云端草稿素材下载失败')
  let bytes = 0
  const digest = createHash('sha256')
  await pipeline(async function* () {
    for await (const chunk of response.body!) {
      bytes += chunk.length
      if (bytes > grant.size_bytes) throw new Error('云端结果超出声明大小')
      digest.update(chunk)
      yield chunk
    }
  }, createWriteStream(destination, { flags: 'wx' }), { signal })
  const sha256 = digest.digest('hex')
  if (bytes !== grant.size_bytes || sha256 !== grant.sha256) throw new Error('云端结果未通过完整性校验')
}

async function waitForJob(licenseId: string, job: DraftCloudJob, destination: string, signal: AbortSignal) {
  if (!job.jobId) throw new Error(job.issue || '云端作业未取得受理编号，可在后台核对')
  const deadline = Date.now() + 3 * 60 * 60_000
  for (let iteration = 0; Date.now() < deadline; iteration++) {
    signal.throwIfAborted()
    const { state } = await productionRequest<{ state: string }>(licenseId, `ai-jobs/${job.jobId}`)
    if (state === 'succeeded') {
      await downloadJob(licenseId, job.jobId, destination, job.capability === 'erase' ? 2 * 1024 ** 3 : 2_000_000, signal)
      return
    }
    if (state === 'reconciling') throw new Error('云端结果待对账，可在后台核对作业')
    if (!['queued', 'running', 'canceling'].includes(state)) throw new Error('供应商未返回可用成果')
    await delay(iteration < 10 ? 5000 : 20_000, undefined, { signal })
  }
  throw new Error('等待结果超时，云端作业仍可在后台查询')
}

export async function processDraftMedia<T>(licenseId: string, source: SourceVideo, jobs: DraftCloudJob[], signal: AbortSignal,
  generate: (media: SourceVideo, visible: boolean, notes: string[]) => Promise<T>) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'workbench-draft-cloud-'))
  try {
    let media = source
    let visible = false
    const notes: string[] = []
    const results = await Promise.all(jobs.map(async (job) => {
      const target = path.join(temp, job.capability === 'erase' ? 'clean.mp4' : 'speech.srt')
      try {
        await waitForJob(licenseId, job, target, signal)
        if (job.capability === 'erase') {
          const info = await probeVideo(target, signal)
          if (Math.abs(info.seconds - source.seconds) > 0.5) throw new Error('擦除结果与原片时长不符')
          await decodeVideo(target, false, signal)
          return { video: { ...source, ...info, ...await fileDigest(target, signal), file: target, captionSource: source.file } }
        }
        return { captions: target }
      } catch (error) {
        signal.throwIfAborted()
        return { issue: `${job.capability === 'erase' ? '云端去字幕失败，保留原片' : '语音识别失败，继续使用原有字幕来源'}（${error instanceof Error ? error.message : '云端错误'}）` }
      }
    }))
    for (const result of results) {
      if (result.video) { media = result.video; visible = true }
      if (result.issue) notes.push(result.issue)
    }
    const captions = results.find((result) => result.captions)?.captions
    if (captions) media = { ...media, captions }
    return await generate(media, visible, notes)
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}
