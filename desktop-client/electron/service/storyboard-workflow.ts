import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, lstat, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, dialog, type BrowserWindow } from 'electron'
import { dramaProviderNames, type DramaScriptFormat } from '../../shared/drama-analysis'
import type { OutputEpisodeSelection } from '../../shared/production'
import { newStoryboardWorkflow, pipelineGenres, pipelineStages, qualityLabels, sourceAssetStage, stagesThrough, storyboardOriginal, summarizeWorkflow, whiteModelStage, workflowInProgress, type PipelineProject, type ReverseScript, type StoryboardWorkflow, type StoryboardWorkflowOperations, type TimedDialogue, type WhiteModelRunOptions, type WorkflowShot, type WorkflowStage, type WorkflowSummary } from '../../shared/storyboard-workflow'
import { composeVisualPrompt, systemStyles, sourceStyle, visualStyleDirection } from '../../shared/style-presets'
import { CloudError } from './cloud'
import { createMaterialQuote, discardMaterialQuote, readMaterialJob, resumeMaterialObservation, submitMaterialQuote, type MaterialQuote } from './material-cloud'
import { frameAt, readEpisodeDialogue, readMaterialFile } from './material-media'
import { resolveStoryboardEpisode } from './media-ipc'
import { decodeVideo, extractSpeechTrack, fileDigest, mediaTool, probeVideo } from './production-media'
import { database, getStoryboardConcurrency } from './settings-store'
import { getLibraryDrama } from './drama-library-store'
import { licensing } from './license-session'
import { StoryboardRunner } from './storyboard-runner'
import { detectShotCuts, indexNovel, physicalCutIntervals, shotIntervals, writeSourceClip } from './storyboard-local'
import { projectAssetDirections } from './personal-asset-store'
import { applyAdaptationRow, executePipelineStage, PipelineArtifactError, readPipelineProject, recordPipelineGenre } from './script-pipeline'
import { episodeSourceProfile } from './source-profile'
import { resolveStylePreset } from './style-presets'
import { buildReverseScript, mergeRecognizedDialogue, parseScriptSubtitles, readAdaptationRow, renderAdaptation, renderReverseScript } from './storyboard-script'
import { recognizeLocalDialogue } from './script-recognition'
import { generateWhiteModel, whiteModelFiles } from './white-model'
import { applyDramaAnalysis, dramaDialogue } from './drama-analysis'
import { auditArchivedDramaMarkdown, dramaVideoInput, prepareDramaArchive } from './drama-analysis-archive'
import { importDramaEpisode } from './drama-episode-import'
import { writeReverseCardClips } from './reverse-shot-cards'
import { WhiteModelPlanError } from './white-model-agent'
import { whiteModelRuntime } from './white-model-runtime'
import { generateSourceAssets } from './source-asset-generation'

interface CloudWork { key: string; requestId: string; quote: MaterialQuote; jobId?: string; failed?: boolean; completed?: boolean;
  observationStopped?: boolean; resumeObservation?: boolean }
interface CloudBudget { budget: number; reserved: number }
interface WhiteModelJob {
  id: string
  options: WhiteModelRunOptions
  pending: string[]
}
interface DialogueEvidence { cues: TimedDialogue[]; source: ReverseScript['dialogueSource']; audio: boolean }
interface StoredWorkflow extends StoryboardWorkflow {
  license: string
  queueOrder?: number
  fingerprint?: string
  sourceHash?: string
  duration?: number
  aspectRatio?: string
  intervals?: [number, number][]
  cloud: Record<string, CloudWork>
  analyzed: string[]
  images: Record<string, { main: string; grid: string[] }>
  pipelineProject?: PipelineProject
  pipelineVersions?: Partial<Record<WorkflowStage, number>>
  transcribe?: boolean
  /** Provider options are fixed for a submitted analysis until the user restarts the script. */
  scriptFormat?: DramaScriptFormat
  dramaArchive?: string
  dramaMapped?: boolean
  dialogueEvidence?: DialogueEvidence
  adaptationInput?: { text: string; edited: boolean; assetDirections: string; feedback?: string }
  whiteModelJob?: WhiteModelJob
  reversePhase?: NonNullable<WorkflowSummary['reverseProgress']>['phase']
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const keyFor = (input: OutputEpisodeSelection, license?: string) => hash(JSON.stringify(license
  ? [license, input.dramaId, input.outputId, input.episode] : [input.dramaId, input.outputId, input.episode]))
const text = (value: unknown, maximum = 4000) => typeof value === 'string' ? value.trim().slice(0, maximum) : ''
const rootFor = (value: StoredWorkflow) => path.join(app.getPath('userData'), 'workbench-data', 'storyboard', value.id)
const whiteModelFolder = (root: string, shot: string, version: string) => path.join(root, 'white-model', shot, version)
const whiteModelSignals = new Map<string, AbortController>()
const pendingReverseClips = new Map<string, Promise<void>>()
const reverseCardsVersion = 1

function storage() {
  const db = database()
  db.exec('CREATE TABLE IF NOT EXISTS storyboard_workflow (id TEXT PRIMARY KEY, drama_id TEXT NOT NULL, value TEXT NOT NULL)')
  return db
}
function persist(value: StoredWorkflow) {
  storage().prepare('INSERT INTO storyboard_workflow (id, drama_id, value) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value')
    .run(value.id, value.dramaId, JSON.stringify(value))
}
function prepareStoredWorkflow(saved: StoredWorkflow) {
  const legacy = saved as StoredWorkflow & { sourceAssetBudget?: number; sourceAssetCharges?: Record<string, number> }
  if (legacy.sourceAssetBudget) saved.autoSourceAssets ??= true
  delete legacy.sourceAssetBudget
  delete legacy.sourceAssetCharges
  saved.stylePreset ??= systemStyles.find(({ id }) => id === saved.style) ?? sourceStyle
  for (const [key, label] of [...pipelineStages, whiteModelStage, sourceAssetStage]) {
    if (!saved.stages.some((stage) => stage.key === key)) saved.stages.push({ key, label, state: 'pending' })
  }
  return saved
}

function load(input: OutputEpisodeSelection): StoredWorkflow | undefined {
  const license = licensing.currentLicenseID()
  if (!license) return
  restoreStoryboardQueue()
  for (const id of [keyFor(input, license), keyFor(input)]) {
    const current = runner.current(id)
    if (current?.license === license) return current
    const row = storage().prepare('SELECT value FROM storyboard_workflow WHERE id = ?').get(id)
    const saved = typeof row?.value === 'string' ? JSON.parse(row.value) as StoredWorkflow : undefined
    if (saved?.license === license) return prepareStoredWorkflow(saved)
  }
}
async function atomic(file: string, bytes: string | Buffer) {
  await mkdir(path.dirname(file), { recursive: true })
  const pending = file + '.pending'
  await writeFile(pending, bytes)
  await rename(pending, file)
}
async function source(value: StoredWorkflow) {
  const file = await resolveStoryboardEpisode(value)
  const stat = await lstat(file)
  const fingerprint = hash(JSON.stringify([file, stat.size, stat.mtimeMs]))
  if (value.fingerprint && value.fingerprint !== fingerprint) throw new Error('原片在处理期间发生变化，请重新扫描并使用新的成片版本')
  value.fingerprint = fingerprint
  return file
}
async function metadata(file: string) {
  const { stdout } = await mediaTool('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries',
    'stream=width,height,avg_frame_rate,nb_read_frames:format=duration', '-of', 'json', file], 120000)
  const data = JSON.parse(stdout.toString())
  const stream = data.streams?.[0]
  const [numerator, denominator] = String(stream?.avg_frame_rate).split('/').map(Number)
  const fps = Number(numerator) / Number(denominator)
  const duration = Number(data.format?.duration)
  if (!(duration > 0) || !(stream?.width > 0) || !(stream.height > 0) || !(fps > 0)) throw new Error('生成视频的尺寸、时长或帧率无效')
  return { duration, width: Number(stream.width), height: Number(stream.height), fps, frames: Number(stream.nb_read_frames) || undefined }
}

type BufferedCloudKind = 'storyboard' | 'video_generation' | 'image_generation' | 'speech_to_text'

async function cloud(value: StoredWorkflow, key: string, kind: BufferedCloudKind, duration: number,
  assets: Parameters<typeof createMaterialQuote>[3], input: Record<string, unknown>, checkpoint: () => void, budget: CloudBudget | null = value) {
  const maximum = { video_generation: 256, image_generation: 20, storyboard: 2, speech_to_text: 2 }[kind]
  return cloudResult(value, key, kind, duration, assets, input, checkpoint, async (job) => {
    const result = await readMaterialJob(job, true, maximum * 1024 * 1024)
    return { ...result, output: result.artifact }
  }, budget)
}

/** 报价及提交幂等键都在提交前写入 SQLite；网络超时后继续查询同一云端作业。 */
async function cloudResult<T>(value: StoredWorkflow, key: string, kind: BufferedCloudKind | 'drama_analysis',
  duration: number, assets: Parameters<typeof createMaterialQuote>[3], input: Record<string, unknown>, checkpoint: () => void,
  read: (job: string, signal?: AbortSignal) => Promise<{ state: string; output?: T; diagnostic?: string; settledAmount?: number; nextCheckAt?: number;
    providerState?: string; cachedResult?: boolean }>,
  budget: CloudBudget | null = value) {
  if (value.license !== licensing.currentLicenseID()) throw new Error('当前激活账号已变化，请切回创建本任务的账号后继续')
  let work = value.cloud[key]
  if (!work) {
    const quote = await createMaterialQuote(kind, value.episode, duration, assets, input, value.license, kind === 'drama_analysis'
      ? (phase) => showDramaCloudState(value, phase, checkpoint) : undefined)
    if (value.through !== 'script' && budget && budget.reserved + quote.amount > budget.budget) {
      await discardMaterialQuote(quote, randomUUID(), value.license).catch(() => undefined)
      throw new Error('本集报价累计超过自动生成预算，已保留当前进度。可提高预算后继续。')
    }
    work = { key, quote, requestId: randomUUID() }
    value.cloud[key] = work
    if (budget) budget.reserved += quote.amount
    checkpoint()
  }
  if (work.failed) throw new Error('该云端作业已失败，请使用“重试当前步骤”')
  const pausing = () => value.state === 'pausing'
  if (pausing()) return undefined
  if (!work.jobId) {
    try { work.jobId = await submitMaterialQuote(work.quote, work.requestId, value.license) }
    catch (cause) {
      if (cause instanceof CloudError && ['QUOTE_EXPIRED', 'QUOTE_CHANGED', 'PROVIDER_CHANGED', 'PROVIDER_UNAVAILABLE', 'INSUFFICIENT_QUOTA', 'AI_BUDGET_UNAVAILABLE'].includes(cause.code)) {
        work.failed = true
        if (budget) budget.reserved -= work.quote.amount
        checkpoint()
      }
      throw cause
    }
    checkpoint()
  }
  const jobId = work.jobId
  if (work.resumeObservation) {
    await resumeMaterialObservation(jobId, value.license)
    work.resumeObservation = work.observationStopped = undefined
    checkpoint()
  }
  const operation = work
  async function poll(signal?: AbortSignal) {
    let interval = 3000
    while (!pausing() && !signal?.aborted) {
      if (value.license !== licensing.currentLicenseID()) throw new Error('当前激活账号已变化，请切回创建本任务的账号后继续')
      const result = await read(jobId, signal)
      if (result.state === 'succeeded' && result.output !== undefined || result.state === 'result_expired') {
        if (kind === 'drama_analysis' && !operation.completed) {
          if (budget && result.settledAmount !== undefined && result.settledAmount <= operation.quote.amount) {
            budget.reserved -= operation.quote.amount - result.settledAmount
          }
          operation.completed = true
          checkpoint()
        }
        if (result.state === 'result_expired') {
          operation.failed = true
          checkpoint()
          throw new Error('火山产物已超过下载有效期。可选择重新解析，新的作业会重新报价。')
        }
        return result.output
      }
      if (['failed', 'canceled'].includes(result.state)) {
        if (budget) budget.reserved -= operation.quote.amount
        operation.failed = true
        checkpoint()
        const diagnostics: Record<string, string> = {
          drama_public_storage_required: '云端剧情解析需要能向供应商提供公网 HTTPS 下载地址的对象存储',
          drama_provider_rejected: '剧情解析供应商拒绝了请求，请检查权限、视频格式和时长',
          drama_provider_failed: '剧情解析供应商处理失败，请检查原片要求后重试',
          drama_provider_busy: '供应商当前配额忙，预占已退回。可稍后手动重试。',
          input_duration_unverified: kind === 'drama_analysis' ? '无法核验原片时长，请确认对象存储支持分段读取、视频可播放' : '无法核验媒体时长',
          input_duration_over_budget: '媒体的核验时长超过报价上限，请重新扫描并报价',
          queue_wait_expired: '作业在排队期限内未派发，预占已退回。可手动重试。',
          dispatch_wait_expired: '作业派发前未能完成准备，预占已退回。可手动重试。',
        }
        throw new Error(result.diagnostic ? diagnostics[result.diagnostic] ?? result.diagnostic : '云端作业失败')
      }
      if (result.state === 'reconciling') {
        if (budget) budget.reserved -= operation.quote.amount
        operation.failed = true
        checkpoint()
        throw new Error(result.diagnostic === 'drama_result_expired' ? '火山产物下载地址已过期，本步已失败，可重新解析' : '云端结果待核实，本步已失败，可重试当前步骤')
      }
      if (kind === 'drama_analysis') {
        const state = dramaCloudState(result)
        if (state) showDramaCloudState(value, state, checkpoint)
        interval = result.cachedResult ? 3000 : result.state === 'queued' ? 15_000 : Math.min(interval * 1.4, 60_000)
        if (result.nextCheckAt && result.nextCheckAt > Date.now()) interval = Math.max(interval, Math.min(60_000, result.nextCheckAt - Date.now()))
      }
      await delay(interval * (1 + Math.random() / 4), undefined, { signal })
    }
  }
  if (kind !== 'drama_analysis') return poll()
  try {
    return await runner.waitForRemote(value, (signal) => poll(signal))
  } catch (error) {
    if (!pausing() || !(error instanceof Error) || error.name !== 'AbortError') throw error
  } finally {
    value.cloudState = undefined
  }
}

function dramaCloudState(result: { state: string; providerState?: string; cachedResult?: boolean }): StoryboardWorkflow['cloudState'] {
  if (result.cachedResult && result.state === 'queued') return 'cached'
  if (result.state === 'queued') return 'queued'
  if (result.state !== 'running') return undefined
  if (result.providerState === 'completed') return 'volc_archiving'
  if (result.providerState === 'running' || result.providerState === 'processing') return 'volc_running'
  if (result.providerState === 'queued' || result.providerState === 'pending') return 'volc_queued'
  return 'running'
}

function showDramaCloudState(value: StoredWorkflow, state: NonNullable<StoryboardWorkflow['cloudState']>, checkpoint: () => void) {
  if (value.cloudState === state) return
  value.cloudState = state
  checkpoint()
}

async function receiveDramaAnalysis(file: string, root: string, value: StoredWorkflow, checkpoint: () => void) {
  const provider = value.analysisMode
  if (!provider || provider === 'frames') return true
  const durationMs = Math.round(value.duration! * 1000)
  if (durationMs > 120 * 60 * 1000) throw new Error('云端剧情解析单集支持最长 120 分钟')
  if (!value.dramaAnalysis) {
    const version = value.pipelineVersions?.script ?? 0
    const key = 'drama-analysis:' + version
    showDramaCloudState(value, 'verifying_source', checkpoint)
    const source = await dramaVideoInput(file, value.sourceHash)
    const result = await prepareDramaArchive(root, version, provider, durationMs, async (destination) => {
      if (value.state === 'pausing') return
      return cloudResult(value, key, 'drama_analysis', value.duration!, [source], {
        provider, script_format: value.scriptFormat,
      }, checkpoint, async (job, signal) => {
        const result = await readMaterialJob(job, true, 1024 ** 3, value.license, destination, signal,
          () => showDramaCloudState(value, 'downloading', checkpoint))
        return { ...result, output: result.savedFile }
      })
    })
    value.cloudState = undefined
    if (!result) return false
    value.dramaAnalysis = result.analysis
    value.dramaArchive = result.archive
    checkpoint()
  }
  return value.state !== 'pausing'
}

async function analyzeEpisode(file: string, root: string, value: StoredWorkflow, checkpoint: () => void) {
  if (!(await receiveDramaAnalysis(file, root, value, checkpoint))) return false
  if (!value.dramaAnalysis) return true
  if (!value.dramaMapped) {
    const mapped = applyDramaAnalysis(value, value.dramaAnalysis)
    value.analyzed = [...new Set([...value.analyzed, ...mapped])]
    const missing = value.shots.length - mapped.length
    const warnings = value.dramaAnalysis.warnings.filter(({ code }) => code !== 'workbench_uncovered_shots')
    if (missing > 0) warnings.push({ code: 'workbench_uncovered_shots', message: `${missing} 个原片镜头缺少可对齐的画面描述，使用逐镜画面分析补齐。` })
    value.dramaAnalysis.warnings = warnings
    value.dramaMapped = true
    checkpoint()
  }
  return value.state !== 'pausing'
}

async function episodeDialogue(file: string, value: StoredWorkflow, checkpoint: () => void): Promise<DialogueEvidence | undefined> {
  const pausing = () => value.state === 'pausing'
  const durationMs = Math.round(value.duration! * 1000)
  if (value.dramaAnalysis?.dialogue.length) {
    const cues = dramaDialogue(value.dramaAnalysis, durationMs)
    if (cues.length) return { cues, audio: true, source: { kind: 'drama_analysis', label: dramaProviderNames[value.dramaAnalysis.provider] } }
  }
  let evidence = value.dialogueEvidence
  if (!evidence) {
    const local = await readEpisodeDialogue(file, durationMs)
    if (pausing()) return
    if (local.source) {
      const { source } = local
      evidence = { ...local, source, cues: local.cues.map((cue) => ({ ...cue, kind: source.kind })) }
    } else {
      const { ocr, speech, issues, speechDevice } = await recognizeLocalDialogue(file, durationMs, local.audio, pausing)
      if (pausing()) return
      const cues = mergeRecognizedDialogue(ocr, speech)
      const kinds = new Set(cues.map(({ kind }) => kind))
      const localSpeech = speechDevice === 'cuda' ? '本地音频识别（GPU）' : speechDevice === 'cpu' ? '本地音频识别（CPU）' : '本地音频识别'
      const source: ReverseScript['dialogueSource'] = kinds.size > 1
        ? { kind: 'mixed', label: '画面字幕识别与' + localSpeech, speechDevice }
        : kinds.has('ocr') ? { kind: 'ocr', label: '画面字幕识别' }
          : kinds.has('local_speech') ? { kind: 'local_speech', label: localSpeech, speechDevice }
            : { kind: 'unavailable', label: ['未获得可核对的对白', ...issues].join(' · ') }
      evidence = { cues, source, audio: local.audio }
    }
    value.dialogueEvidence = evidence
    checkpoint()
  }
  const key = 'script-speech:' + (value.pipelineVersions?.script ?? 0)
  if (!evidence.audio || !value.transcribe || evidence.cues.length || pausing()) return evidence
  let assets: Parameters<typeof createMaterialQuote>[3] = []
  if (!value.cloud[key]) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-script-upload-'))
    try {
      const audio = path.join(directory, 'speech.mp3')
      await extractSpeechTrack(file, audio)
      assets = [{ bytes: await readMaterialFile(audio, 50 * 1024 * 1024), mime: 'audio/mpeg', purpose: 'source_audio' }]
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined)
    }
  }
  if (pausing()) return
  const artifact = await cloud(value, key, 'speech_to_text', value.duration!, assets, { workflow: 'script_reverse' }, checkpoint)
  if (!artifact) return
  const cues = parseScriptSubtitles(artifact).filter(({ startMs }) => startMs < durationMs)
    .map((cue) => ({ ...cue, kind: 'cloud_speech' as const }))
  return { cues, audio: true, source: { kind: 'cloud_speech', label: cues.length ? '云端音频识别' : '云端音频识别未检出台词' } }
}

async function verifyShot(value: StoredWorkflow, shot: WorkflowShot, root: string, checkpoint: () => void) {
  if (!shot.video || !shot.quality?.technical || shot.quality.screened || value.cloud['check:' + shot.id]?.failed) return
  const file = path.join(root, `${shot.id}.mp4`)
  const offsets = [0.13, 0.38, 0.62, 0.87].map((part) => shot.video!.duration * part)
  const sampled = await Promise.all(offsets.map(async (at, index) => {
    const cache = path.join(root, `${shot.id}-result-${index}.png`)
    const saved = await readFile(cache).catch(() => undefined)
    if (saved) return saved
    const bytes = await frameAt(file, at, 640)
    await atomic(cache, bytes)
    return bytes
  }))
  shot.generatedGrid = offsets.map((atSeconds) => ({ atSeconds }))
  checkpoint()
  const png = [await readFile(path.join(root, value.images[shot.id]!.main)), ...sampled]
  const artifact = await cloud(value, 'check:' + shot.id, 'storyboard', shot.video.duration,
    png.map((bytes) => ({ bytes, purpose: 'storyboard_frame', mime: 'image/png' })), {
      episode: value.episode,
      instruction: [
        '第一张是原片参考图，后四张是重制视频的时间序列。对重制画面自动初筛，只能判断图中可见的内容。',
        `返回 JSON {"checks":{${qualityLabels.map((label) => `"${label}":null`).join(',')}},"consistency":null,"message":""}。`,
        '明确通过为 true，出现问题为 false，遮挡或不可判定为 null。一致性仅综合可见角色、服装和光影，输出 0–100 整数或 null。message 简述问题与所在采样帧。',
        `镜头描述：${shot.description.slice(0, 1200)}`,
      ].join('\n'),
    }, checkpoint)
  if (!artifact) return
  let record: { checks?: Record<string, unknown>; consistency?: unknown; message?: unknown } | undefined
  try { record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(artifact)) } catch { /* 未识别的返回格式仍保留技术检测结果。 */ }
  const entries = qualityLabels.flatMap((label) => {
    const result = record?.checks?.[label]
    return typeof result === 'boolean' ? [[label, result] as const] : []
  })
  if (!record?.checks || !qualityLabels.every((label) => Object.hasOwn(record.checks!, label))) {
    value.cloud['check:' + shot.id]!.failed = true
    shot.quality.message = '视频可解码。视觉模型未返回约定的六项结果。'
  } else {
    shot.quality.checks = Object.fromEntries(entries)
    shot.quality.screened = true
    const score = record.consistency
    shot.quality.consistency = typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 100 ? Math.round(score) : undefined
    shot.quality.message = text(record.message, 1200) || '已完成 AI 抽帧初筛。'
  }
  checkpoint()
}

async function executeWhiteModels(value: StoredWorkflow, root: string, checkpoint: () => void) {
  if (value.state === 'pausing') return
  const job = value.whiteModelJob
  if (!job || !value.physicalCuts?.confirmed) throw new Error('请确认切点后重新启动白模生成')
  const runtime = whiteModelRuntime()
  const controller = new AbortController()
  const { signal } = controller
  whiteModelSignals.set(value.id, controller)
  try {
    for (const shot of value.shots) {
      if (signal.aborted) return
      if (!job.pending.includes(shot.id)) continue
      const clip = path.join(root, shot.sourceClip!)
      const duration = shot.endSeconds! - shot.beginSeconds!
      const version = randomUUID()
      const directory = whiteModelFolder(root, shot.id, version)
      let analyzedKey: string | undefined
      try {
        const result = await generateWhiteModel(runtime, clip, directory, duration, job.options.mode, signal, async (input) => {
          signal.throwIfAborted()
          const key = ['white-model', job.id, shot.id, hash(JSON.stringify(input)).slice(0, 24)].join(':')
          const assets = value.cloud[key] ? [] : await Promise.all(input.timestamps.map(async (at) => ({
            bytes: await frameAt(clip, Math.max(0, at - .004), 480, signal), purpose: 'storyboard_frame' as const, mime: 'image/png',
          })))
          signal.throwIfAborted()
          const output = await cloud(value, key, 'storyboard', duration, assets, { title: '白模分镜分析', episode: value.episode, ...input }, checkpoint, null)
          if (output) analyzedKey = key
          return output
        })
        shot.whiteModel = { ...result, version, mode: job.options.mode, reviewed: false }
        shot.whiteModelError = undefined
        job.pending = job.pending.filter((id) => id !== shot.id)
      } catch (error) {
        if (signal.aborted) return
        const analyzed = analyzedKey ? value.cloud[analyzedKey] : undefined
        if (error instanceof WhiteModelPlanError && analyzed) analyzed.failed = true
        shot.whiteModelError = error instanceof Error ? error.message : '白模生成失败'
        if (error instanceof CloudError && error.code === 'INSUFFICIENT_QUOTA') {
          checkpoint()
          throw error
        }
      }
      checkpoint()
    }
    if (job.pending.length) throw new Error(`${job.pending.length} 个白模镜头生成失败。可在分镜产物里查看原因并重试。`)
  } finally {
    whiteModelSignals.delete(value.id)
  }
}

async function execute(stage: WorkflowStage, value: StoredWorkflow, checkpoint: () => void): Promise<string | void> {
  if (stage === 'sourceAssets') {
    if (value.reverseScript && (!value.analysisImport?.sourceCatalog || value.reverseScript.cardsVersion !== reverseCardsVersion)) {
      saveEpisodeSource(value, value.reverseScript)
      checkpoint()
    }
    await runner.waitForRemote(value, (signal) => generateSourceAssets(value.license, value.dramaId, value.episode, signal, (progress) => {
      value.sourceAssetProgress = progress
      checkpoint()
    }, value.sourceAssetProgress)
      .catch((error: unknown) => { if (!signal.aborted) throw error }))
    return
  }
  const file = await source(value)
  const root = rootFor(value)
  await mkdir(root, { recursive: true })
  if (stage === 'whiteModel') {
    await executeWhiteModels(value, root, checkpoint)
  } else if (stage === 'source') {
    const info = await probeVideo(file)
    value.duration = info.seconds
    value.sourceHash = (await fileDigest(file)).sha256
    const ratio = info.width / info.height
    value.aspectRatio = ratio > 1.15 ? '16:9' : ratio < 0.85 ? '9:16' : '1:1'
    checkpoint()
  } else if (stage === 'cuts') {
    const automaticScript = value.through === 'script'
    const useAnalysisCuts = automaticScript && !!value.analysisMode && value.analysisMode !== 'frames'
    if ((value.through === 'cuts' || automaticScript) && !value.physicalCuts) {
      const durationMs = Math.round(value.duration! * 1000)
      if (useAnalysisCuts && !(await receiveDramaAnalysis(file, root, value, checkpoint))) return
      const segments = useAnalysisCuts ? value.dramaAnalysis?.scenes.flatMap((scene) => scene.segments) : undefined
      const providerCuts = segments?.length ? segments.flatMap(({ startMs, endMs }) =>
        [startMs, ...(durationMs - endMs >= 100 ? [endMs] : [])]) : undefined
      const dialogue = await readEpisodeDialogue(file, durationMs)
      value.intervals = physicalCutIntervals(durationMs, providerCuts ?? await detectShotCuts(file), false, providerCuts ? 1 : undefined)
      value.physicalCuts = { durationMs, cuts: value.intervals.slice(1).map(([begin]) => Math.round(begin * 1000)),
        confirmed: automaticScript, subtitles: dialogue.cues, fromAnalysis: !!providerCuts }
      checkpoint()
    }
    if (!value.intervals) {
      value.intervals = shotIntervals(value.duration!, (await detectShotCuts(file)).map((at) => at / 1000))
      checkpoint()
    }
    for (const [index, [begin, end]] of value.intervals.entries()) {
      if (value.state === 'pausing') return
      const id = hash(value.id + ':' + (value.physicalCuts ? `${begin}:${end}` : index)).slice(0, 24)
      if (value.shots.some((shot) => shot.id === id)) continue
      async function sample(ratio: number, bound: number) {
        const at = begin + (end - begin) * ratio
        try { return { atSeconds: at, bytes: await frameAt(file, at, bound) } }
        catch (error) {
          if (!(error instanceof Error) || error.message !== '无法在所选时间点抽取视频帧') throw error
          return { atSeconds: begin, bytes: await frameAt(file, begin, bound) }
        }
      }
      const main = `${id}-main.png`
      const { atSeconds, bytes } = await sample(0.5, 960)
      await atomic(path.join(root, main), bytes)
      const images: string[] = []
      const grid: { atSeconds: number }[] = []
      for (const [position, ratio] of [0.12, 0.35, 0.65, 0.82].entries()) {
        const name = `${id}-${position}.png`
        const frame = await sample(ratio, 480)
        await atomic(path.join(root, name), frame.bytes)
        grid.push({ atSeconds: frame.atSeconds })
        images.push(name)
      }
      const sourceClip = value.physicalCuts ? `${id}-source.mp4` : undefined
      if (sourceClip) await writeSourceClip(file, path.join(root, sourceClip), begin, end)
      value.images[id] = { main, grid: images }
      value.shots.push({ id, atSeconds, beginSeconds: begin, endSeconds: end, grid, description: '', characters: [], views: [], sourceClip })
      value.shots.sort((a, b) => a.beginSeconds! - b.beginSeconds!)
      checkpoint()
    }
  } else if (stage === 'analysis') {
    if (!(await analyzeEpisode(file, root, value, checkpoint))) return
    const classify = value.outputId === storyboardOriginal
    let analysisFailures = 0
    for (const [index, shot] of value.shots.entries()) {
      if (value.state === 'pausing') return
      if (value.analyzed.includes(shot.id)) continue
      try {
      const images = value.images[shot.id]!
      const previous = value.shots[index - 1]
      const cloudKey = 'analysis:' + (value.pipelineVersions?.script ?? 0) + ':' + shot.id
      const jobKey = value.pipelineVersions?.script ? cloudKey : 'analysis:' + shot.id
      const artifact = await cloud(value, jobKey, 'storyboard', shot.endSeconds! - shot.beginSeconds!,
        await Promise.all([images.main, ...images.grid].map(async (name) => ({ bytes: await readFile(path.join(root, name)), purpose: 'storyboard_frame' as const, mime: 'image/png' }))),
        { title: getLibraryDrama(value.dramaId)?.drama.name, episode: value.episode, timestamps: [shot.atSeconds, ...shot.grid.map((frame) => frame.atSeconds)],
          instruction: [
            '这五张图属于同一镜头：主画面、起幅、动作A、动作B、落幅。结合时序分析，返回 JSON {shots:[{description,location,startsScene,scene,roles,prompt,scale,angle,camera,views,characters,props}]}，shots 仅一项。',
            'location 是简短场地名。仍在同一物理场地时沿用上一镜的名称，光线、景别或角度变化不等于换场。证据不足时留空。',
            '只有存在明确换场或明显的时间跳跃，startsScene 才为 true。存疑时为 false。',
            ...(previous ? [`上一镜场地和动作：${previous.location ?? ''} · ${previous.description.slice(0, 240)}`] : []),
            'description 概括动作与背景。views 是四项字符串，分别对应起幅、动作A、动作B、落幅。每项只记录该参考图能支持的景别、机位、动作和背景，信息不足填空字符串。',
            'characters 必须是 {id,name,appearance,wardrobe,frame} 数组。只记录在画面中可辨认的出场人物，画外说话者不算，无人物填 []。已知人物沿用目录 id，新人物使用包含其区别特征的短代号，姓名未知用外观代称。wardrobe 记录该镜服装，frame 为代表图编号 0–4，0 对应主画面，其余按附图顺序。',
            'props 是 {name,description} 数组。只记录画面中能确认且与动作有关的道具。沿用同一道具的简短名称，无道具填 []。',
            'roles 分述主要人物和配角的外观和衣装。scale 景别、angle 角度、camera 运镜。prompt 描述该镜头的主体、动作与镜头语言，共用的重制风格会在生成时添加。不得根据静帧编造台词、配乐、原著或质量评分。',
            ...(classify ? [`在 shots[0] 中附加 genre。结合原剧名和镜头内容，从${pipelineGenres.join('、')}中选出最符合原剧的一项，证据不足时留空。`,
              '附加 sourceLook: {style,color,lighting}，分别用短语描述原片的视觉媒介或摄影风格、主色调和布光。仅依据原片画面，证据不足的字段留空。'] : []),
            '根据原片记录剧情、角色身份、服装和动作。重制的视觉要求仅用于提示词中的画面表现。',
            `重制风格：\n${visualStyleDirection(value.stylePreset ?? sourceStyle, 'image')}`,
            `已知角色：${JSON.stringify(value.characters.slice(-20).map(({ id, name, appearance, wardrobe }) => ({
              id, name, appearance: appearance.slice(0, 100), wardrobe: wardrobe.slice(0, 100),
            })))}`,
          ].join('\n'),
        }, checkpoint)
      if (!artifact) return
      let parsed
      try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(artifact).trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, '')) }
      catch {
        value.cloud[jobKey]!.failed = true
        checkpoint()
        throw new Error('画面分析返回的 JSON 无法读取，可重试该镜头')
      }
      const result = parsed?.shots?.[0]
      const characterItems: unknown[] | undefined = Array.isArray(result?.characters) ? result.characters : undefined
      if (parsed?.shots?.length !== 1 || !text(result?.description) || (value.physicalCuts && (!characterItems ||
        characterItems.length > 40 || characterItems.some((item) => !item || typeof item !== 'object' ||
          !('id' in item && text(item.id, 60)) || !('name' in item && text(item.name, 100)))))) {
        value.cloud[jobKey]!.failed = true
        checkpoint()
        throw new Error('云端画面分析没有返回该镜头的结构化描述或角色清单')
      }
      const genreHint = pipelineGenres.find((genre) => genre === text(result.genre, 30))
      const sourceLook = classify ? { style: text(result.sourceLook?.style, 48), color: text(result.sourceLook?.color, 48),
        lighting: text(result.sourceLook?.lighting, 48) } : undefined
      const rawViews: unknown[] = Array.isArray(result.views) ? result.views : []
      const rawProps: unknown[] = Array.isArray(result.props) ? result.props : []
      shot.observedProps = rawProps.slice(0, 30).flatMap((value) => {
        if (!value || typeof value !== 'object' || !('name' in value)) return []
        const name = text(value.name, 80)
        return name ? [{ name, description: 'description' in value ? text(value.description, 1000) : '' }] : []
      })
      const viewsMatchFrames = rawViews.length === shot.grid.length && rawViews.every((item) => typeof item === 'string')
      Object.assign(shot, { description: text(result.description), location: text(result.location, 100), scene: text(result.scene), roles: text(result.roles), prompt: text(result.prompt), analysisPrompt: text(result.prompt), genreHint, sourceLook,
        startsScene: result.startsScene === true, viewsMatchFrames,
        scale: text(result.scale, 40), angle: text(result.angle, 40), camera: text(result.camera, 80),
        views: rawViews.slice(0, 12).map((item) => text(item, 1600)) })
      shot.characterEvidence = []
      for (const item of Array.isArray(result.characters) ? result.characters.slice(0, 40) : []) {
        if (!text(item?.name, 100) || !text(item?.id, 60)) continue
        const rawId = text(item.id, 60)
        const id = value.characters.some((character) => character.id === rawId) ? rawId : hash(value.dramaId + ':' + rawId).slice(0, 24)
        if (!value.characters.some((character) => character.id === id)) value.characters.push({ id, name: text(item.name, 100), appearance: text(item.appearance, 2000), wardrobe: text(item.wardrobe, 2000) })
        if (!shot.characters.includes(id)) {
          shot.characters.push(id)
          shot.characterEvidence.push({ characterId: id, wardrobe: text(item.wardrobe, 2000),
            frame: Number.isInteger(item.frame) && item.frame >= 0 && item.frame <= shot.grid.length ? Number(item.frame) : undefined })
        }
      }
      value.analyzed.push(shot.id)
      checkpoint()
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        analysisFailures++
        checkpoint()
      }
    }
    if (analysisFailures) return `${analysisFailures} 个镜头分析失败，其余镜头已继续。可重试失败镜头。`
  } else if (stage === 'script') {
    const pauseRequested = () => value.state === 'pausing'
    value.reversePhase = 'dialogue'
    checkpoint()
    const evidence = await episodeDialogue(file, value, checkpoint)
    if (!evidence || pauseRequested()) return
    value.reversePhase = 'organizing'
    checkpoint()
    const reverseScript = buildReverseScript(value.shots, evidence.cues, evidence.source)
    reverseScript.sourceHash = value.sourceHash ??= (await fileDigest(file)).sha256
    if (pauseRequested()) return
    const lines = new Map<string, string[]>()
    for (const cue of reverseScript.cues) {
      const dialogue = lines.get(cue.primaryShotId) ?? []
      dialogue.push(cue.text)
      lines.set(cue.primaryShotId, dialogue)
    }
    for (const shot of value.shots) shot.dialogue = lines.get(shot.id)?.join('\n') ?? ''
    value.reverseScript = reverseScript
    if (value.outputId === storyboardOriginal) {
      saveEpisodeSource(value, reverseScript)
      value.reversePhase = 'clips'
      checkpoint()
      if (!await writeReverseCardClips(file, root, reverseScript.sourceHash, reverseScript.cards!, pauseRequested, checkpoint)) return
      const { genre } = episodeSourceProfile(value)
      if (genre) recordPipelineGenre(value.dramaId, value.license, genre)
    } else value.script = renderReverseScript(reverseScript, value.shots)
  } else if (stage === 'characters') {
    if (!value.characters.length) return '视觉模型未返回结构化角色资产；保留画面人物描述。'
  } else if (stage === 'novel') {
    const entry = getLibraryDrama(value.dramaId)
    if (!entry) throw new Error('剧目已移出素材库')
    const sourceRoot = await realpath(path.join(entry.directory, entry.drama.name))
    if (path.dirname(sourceRoot) !== await realpath(entry.directory)) throw new Error('素材目录位置已变化')
    const passages: { text: string; source: string }[] = []
    const entries = await readdir(sourceRoot, { withFileTypes: true })
    for (const entry of entries.filter((item) => item.isFile() && /(?:原著|小说).*\.(?:txt|md)$/i.test(item.name)).slice(0, 8)) {
      const bytes = await readMaterialFile(path.join(sourceRoot, entry.name), 8 * 1024 * 1024).catch(() => undefined)
      if (!bytes) continue
      let contents: string
      try { contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { contents = new TextDecoder('gb18030').decode(bytes) }
      // 连续窗口保留跨段落语义，索引由客户端自动建立。
      const paragraphs = contents.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      for (let i = 0; i < paragraphs.length && passages.length < 30_000; i++) {
        const line = paragraphs[i]!
        if (line.length > 1000) {
          for (let start = 0; start < line.length && passages.length < 30_000; start += 650) {
            passages.push({ text: line.slice(start, start + 900), source: `${entry.name} · 第${i + 1}段 +${start}字` })
          }
        } else {
          const paragraph = paragraphs.slice(i, i + 3).join('\n').slice(0, 1000)
          if (paragraph.length >= 30) passages.push({ text: paragraph, source: `${entry.name} · 第${i + 1}段` })
        }
      }
    }
    if (!passages.length) return '素材目录没有可检索的原著/小说文本；在线小说检索服务尚未接入。'
    const match = indexNovel(passages)
    for (const shot of value.shots) {
      const dialogueMatch = shot.dialogue ? match(shot.dialogue) : undefined
      shot.novel = dialogueMatch ?? match([shot.description, shot.roles, shot.scene].join(' '))
    }
    if (value.shots.some((shot) => !shot.novel)) return '已自动检索本地原文，部分镜头未命中相关段落。'
  } else if (stage === 'prompts') {
    const directions = projectAssetDirections(value.license, value.dramaId, value.episode)
    for (const shot of value.shots) {
      const characters = value.characters.filter((item) => shot.characters.includes(item.id))
      shot.analysisPrompt ||= shot.prompt || shot.description
      const style = value.stylePreset ?? sourceStyle
      shot.prompt = composeVisualPrompt([shot.analysisPrompt,
        characters.map((item) => `@${item.name}：${item.appearance}；服装：${item.wardrobe}`).join('\n'),
        directions, shot.views.join('\n'), shot.ambience && '原片声音：' + shot.ambience,
        '角色外观和服装一致，手部结构自然，光影连贯，材质符合选定风格。'].filter(Boolean).join('\n'),
      style, 'video', style.id === 'source' ? '参考图提供原剧的角色、构图和视觉风格。' : '参考图提供角色和构图；按下列风格重制画面。')
    }
  } else if (stage === 'generation') {
    let generationFailures = 0
    for (const shot of value.shots) {
      if (value.state === 'pausing') return
      try {
      if (shot.video) {
        await verifyShot(value, shot, root, checkpoint)
        continue
      }
      const destination = path.join(root, `${shot.id}.mp4`)
      let exists = (await lstat(destination).catch(() => undefined))?.isFile()
      if (!exists) {
        const artifact = await cloud(value, 'video:' + shot.id, 'video_generation', Math.max(2, Math.ceil(shot.endSeconds! - shot.beginSeconds!)),
          [{ bytes: await readFile(path.join(root, value.images[shot.id]!.main)), purpose: 'reference_image', mime: 'image/png' }],
          { prompt: shot.prompt, duration_ms: Math.max(2, Math.ceil(shot.endSeconds! - shot.beginSeconds!)) * 1000, aspect_ratio: value.aspectRatio ?? '9:16' }, checkpoint)
        if (!artifact) return
        if (artifact.length < 12 || artifact.toString('ascii', 4, 8) !== 'ftyp') {
          value.cloud['video:' + shot.id]!.failed = true
          checkpoint()
          throw new Error('生成服务未返回 MP4 视频')
        }
        await atomic(destination, artifact)
        exists = true
      }
      if (exists) {
        try {
          shot.video = { id: value.cloud['video:' + shot.id]?.jobId || shot.id, ...await metadata(destination) }
          await decodeVideo(destination, true)
          shot.quality = { technical: true, message: '视频可解码，正在进行 AI 抽帧初筛', checks: {} }
        } catch (cause) {
          await rename(destination, destination + '.invalid')
          shot.video = undefined
          value.cloud['video:' + shot.id]!.failed = true
          checkpoint()
          throw cause
        }
      }
      checkpoint()
      await verifyShot(value, shot, root, checkpoint)
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        generationFailures++
        checkpoint()
      }
    }
    if (generationFailures) return `${generationFailures} 个镜头生成失败，其余镜头已继续。可重试失败镜头。`
  } else if (stage === 'quality') {
    for (const shot of value.shots) {
      if (value.state === 'pausing') return
      if (!shot.quality?.technical) throw new Error('存在未通过解码核验的镜头，暂无法合成')
      await verifyShot(value, shot, root, checkpoint)
    }
    if (value.shots.some((shot) => qualityLabels.some((label) => shot.quality?.checks[label] !== true))) {
      return '有镜头未通过或无法判定，合成仅供预览。各镜详情中可查看 AI 抽帧结果。'
    }
  } else if (stage === 'assembly') {
    const dimensions = value.aspectRatio === '16:9' ? '1920:1080' : value.aspectRatio === '1:1' ? '1080:1080' : '1080:1920'
    // 统一成片规格；按源镜长修剪并补尾帧，保留每个镜头在原片中的位置。
    for (const shot of value.shots) {
      if (value.state === 'pausing') return
      const name = `${shot.id}-timeline.mp4`
      if ((await lstat(path.join(root, name)).catch(() => undefined))?.isFile()) continue
      const pending = path.join(root, `${shot.id}-timeline.pending.mp4`)
      await mediaTool('ffmpeg', ['-nostdin', '-y', '-v', 'error', '-i', path.join(root, `${shot.id}.mp4`), '-an',
        '-vf', `scale=${dimensions}:force_original_aspect_ratio=decrease,pad=${dimensions}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=26,tpad=stop_mode=clone:stop_duration=12`,
        '-t', String(shot.endSeconds! - shot.beginSeconds!), '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p', pending], 300000)
      await rename(pending, path.join(root, name))
    }
    const list = path.join(root, 'timeline.txt')
    await atomic(list, value.shots.map((shot) => `file '${shot.id}-timeline.mp4'`).join('\n'))
    const pending = path.join(root, 'episode.pending.mp4')
    await mediaTool('ffmpeg', ['-nostdin', '-y', '-v', 'error', '-f', 'concat', '-safe', '1', '-i', list, '-c', 'copy', '-movflags', '+faststart', pending], 300000)
    await rename(pending, path.join(root, 'episode.mp4'))
    // 原音暂不自动复制：这份是画面合成预览，未接入音轨分析/配音。
    value.preview = 'episode.mp4'
    await atomic(path.join(root, 'manifest.json'), JSON.stringify({ episode: value.episode, style: value.style, stylePreset: value.stylePreset, shots: value.shots }, null, 2))
  } else {
    const project = value.pipelineProject ?? readPipelineProject(value.dramaId)
    if (stage === 'adaptation' && !value.adaptationInput) {
      const projectRow = database().prepare('SELECT value FROM storyboard_project WHERE drama_id = ?').get(value.dramaId)
      const saved = projectRow ? JSON.parse(String(projectRow.value)) as { scripts?: Record<string, string> } : undefined
      const edited = saved?.scripts?.[JSON.stringify([value.outputId, value.episode])]?.trim()
      value.adaptationInput = {
        text: edited || value.script, edited: !!edited, assetDirections: projectAssetDirections(value.license, value.dramaId, value.episode).slice(0, 2400),
      }
      checkpoint()
    }
    const version = value.pipelineVersions?.[stage] ?? 0
    const legacyJob = stage === 'adaptation' && !!value.cloud['pipeline:' + version + ':adaptation']
    let key: string | undefined
    try {
      return await executePipelineStage(stage, value, root, project,
        (id) => readFile(path.join(root, value.images[id]!.main)),
        (name, kind, duration, assets, input) => {
          key = 'pipeline:' + version + ':' + name
          return cloud(value, key, kind, duration, assets, input, checkpoint)
        }, checkpoint, { ...(value.adaptationInput ?? { text: value.script, edited: false, assetDirections: '' }), legacyJob })
    } catch (error) {
      const work = key ? value.cloud[key] : undefined
      if ((error instanceof SyntaxError || error instanceof PipelineArtifactError) && work) work.failed = true
      if (stage === 'adaptation' && !Object.keys(value.cloud).some((name) => name.startsWith('pipeline:' + version + ':adaptation'))) {
        value.adaptationInput = undefined
      }
      throw error
    }
  }
}
const runner = new StoryboardRunner<StoredWorkflow>(persist, execute, (value) => value.license === licensing.currentLicenseID())
let restoredLicense: string | undefined

export function suspendWhiteModelsOnQuit() {
  for (const [id, controller] of whiteModelSignals) {
    const value = runner.current(id)
    try {
      if (value?.through === 'whiteModel') runner.pause(value)
    } catch (error) {
      console.error('Could not checkpoint the white-model job on quit', error)
    } finally {
      controller.abort()
    }
  }
}

export function setStoryboardConcurrency(concurrency: number) {
  runner.setConcurrency(concurrency)
}

export function restoreStoryboardQueue() {
  const license = licensing.currentLicenseID()
  if (!license) {
    restoredLicense = undefined
    return
  }
  if (license === restoredLicense) {
    runner.drain()
    return
  }
  const rows = storage().prepare(`SELECT value FROM storyboard_workflow
    WHERE json_extract(value, '$.license') = ? AND json_extract(value, '$.state') IN ('queued', 'running', 'pausing')`).all(license)
  const pending = rows.map(({ value }) => prepareStoredWorkflow(JSON.parse(String(value)) as StoredWorkflow))
    .sort((a, b) => Number(a.state === 'queued') - Number(b.state === 'queued') ||
      (a.queueOrder ?? Date.parse(a.updatedAt)) - (b.queueOrder ?? Date.parse(b.updatedAt)))
  runner.setConcurrency(getStoryboardConcurrency())
  for (const value of pending) {
    if (runner.current(value.id)) continue
    if (value.state === 'pausing') runner.pause(value)
    else runner.start(value)
  }
  restoredLicense = license
}

function publicValue(value: StoredWorkflow, preview: (file: string) => string): StoryboardWorkflow {
  const { images } = value
  const result: StoryboardWorkflow = { id: value.id, dramaId: value.dramaId, outputId: value.outputId, episode: value.episode, revision: value.revision,
    state: value.state, queuePosition: runner.position(value.id), through: value.through, style: value.style, stylePreset: value.stylePreset, budget: value.budget, reserved: value.reserved, createdAt: value.createdAt, updatedAt: value.updatedAt,
    stages: value.stages, characters: value.characters, shots: [], script: value.script,
    cloudState: value.cloudState, analysisImport: value.analysisImport, autoSourceAssets: value.autoSourceAssets,
    physicalCuts: value.physicalCuts, whiteModelMode: value.whiteModelJob?.options.mode, error: value.error, analysisMode: value.analysisMode }
  const root = rootFor(value)
  const pipeline = value.pipeline
  const media = (file?: string) => file ? preview(path.join(root, file)) : undefined
  const reverseScript = value.reverseScript && structuredClone(value.reverseScript)
  for (const scene of reverseScript?.cards ?? []) for (const shot of scene.shots) {
    shot.image = media(shot.image)
    shot.clip = media(shot.clip)
  }
  const analysis = value.dramaAnalysis && structuredClone(value.dramaAnalysis)
  if (analysis) {
    for (const item of [...analysis.scenes, ...analysis.people]) item.images = item.images.slice(0, 4).map((file) => media(file)!)
    for (const person of analysis.people) person.faces = person.faces?.slice(0, 4).map((face) => ({ ...face, image: media(face.image)! }))
    for (const scene of analysis.scenes) {
      for (const segment of scene.segments) segment.image = media(segment.image)
    }
    for (const video of analysis.videos) {
      video.speech = media(video.speech)
      video.background = media(video.background)
    }
  }
  return { ...structuredClone(result), reverseScript, preview: media(value.preview), dramaAnalysis: analysis,
    characters: value.characters.map((person) => ({ ...structuredClone(person), reference: media(person.reference) })),
    pipeline: pipeline && { ...structuredClone(pipeline), preview: media(pipeline.preview),
      assets: pipeline.assets.map((asset) => ({ ...asset, image: media(asset.image), sourceImage: media(asset.sourceImage) })),
      boards: pipeline.boards.map((board) => ({ ...board, image: media(board.image), video: media(board.video) })) },
    shots: value.shots.map((shot) => ({ ...structuredClone(shot), sourceClip: media(shot.sourceClip), image: images[shot.id] ? preview(path.join(root, images[shot.id]!.main)) : undefined,
      dramaEvidence: shot.dramaEvidence && { ...shot.dramaEvidence, image: media(shot.dramaEvidence.image) },
      whiteModel: shot.whiteModel && { ...structuredClone(shot.whiteModel),
        video: preview(path.join(whiteModelFolder(root, shot.id, shot.whiteModel.version), whiteModelFiles[0])),
        comparison: preview(path.join(whiteModelFolder(root, shot.id, shot.whiteModel.version), whiteModelFiles[4])) },
      grid: shot.grid.map((frame, index) => ({ ...frame, image: images[shot.id]?.grid[index] ? preview(path.join(root, images[shot.id]!.grid[index]!)) : undefined })),
      generatedGrid: shot.generatedGrid?.map((frame, index) => ({ ...frame, image: preview(path.join(root, `${shot.id}-result-${index}.png`)) })),
      video: shot.video ? { ...shot.video, url: preview(path.join(root, `${shot.id}.mp4`)) } : undefined })) }
}
function saveEpisodeSource(value: StoredWorkflow, script: ReverseScript) {
  const entry = getLibraryDrama(value.dramaId)
  const result = importDramaEpisode(value, value.license, entry?.drama.outputTitle || entry?.drama.name || '原片分镜', value.images)
  const key = (sceneId: string, shot: { id: string; startMs: number; endMs: number }) => JSON.stringify([sceneId, shot.id, shot.startMs, shot.endMs])
  const clips = new Map(script.cards?.flatMap((scene) => scene.shots.map((shot) => [key(scene.id, shot), shot.clip] as const)))
  for (const scene of result.cards) for (const shot of scene.shots) shot.clip = clips.get(key(scene.id, shot))
  value.analysisImport = result.summary
  script.cards = result.cards
  script.cardsVersion = reverseCardsVersion
  value.script = [value.dramaAnalysis?.plot, renderReverseScript(script, value.shots)].filter(Boolean).join('\n\n')
}

/** Upgrade a completed episode from its existing analysis and original file. */
async function prepareReverseClips(value: StoredWorkflow) {
  const cards = value.reverseScript?.cards
  if (!cards?.some((scene) => scene.shots.some((shot) => !shot.clip))) return
  let pending = pendingReverseClips.get(value.id)
  if (!pending) {
    const copy = structuredClone(cards)
    const version = value.pipelineVersions?.script
    const isCurrent = () => licensing.currentLicenseID() === value.license && !runner.current(value.id)
    pending = Promise.resolve().then(async () => {
      if (!isCurrent()) return
      const file = await source(value)
      const sourceHash = value.reverseScript?.sourceHash ?? value.sourceHash ?? (await fileDigest(file)).sha256
      if (!await writeReverseCardClips(file, rootFor(value), sourceHash, copy, () => !isCurrent()) || !isCurrent()) return
      const latest = load(value)
      if (latest?.id !== value.id || !latest.reverseScript || !scriptReady(latest) || latest.pipelineVersions?.script !== version) return
      latest.reverseScript.cards = copy
      latest.reverseScript.sourceHash ??= sourceHash
      runner.checkpoint(latest)
    }).finally(() => { pendingReverseClips.delete(value.id) })
    pendingReverseClips.set(value.id, pending)
  }
  await pending
}

export async function readStoryboardWorkflow(input: StoryboardWorkflowOperations['controller/materials/readWorkflow'][0], preview: (file: string) => string) {
  let value = load(input)
  if (value?.dramaAnalysis?.provider === 'volc' && !value.dramaAnalysis.markdownCheck && value.dramaArchive && !runner.current(value.id)) {
    const revision = value.revision
    await auditArchivedDramaMarkdown(value.dramaAnalysis, path.join(rootFor(value), path.dirname(value.dramaArchive), 'content'))
    const latest = load(input)
    if (latest?.revision === revision && !runner.current(value.id)) runner.checkpoint(value)
    else value = latest
  }
  if (value?.outputId === storyboardOriginal && scriptReady(value) && (!value.analysisImport?.sourceCatalog || value.reverseScript?.cardsVersion !== reverseCardsVersion) &&
    value.reverseScript && value.shots.length && !runner.current(value.id)) {
    const entry = getLibraryDrama(value.dramaId)
    if (entry?.drama.available) {
      saveEpisodeSource(value, value.reverseScript)
      runner.checkpoint(value)
    }
  }
  if (input.prepareReverseClips === true && value?.outputId === storyboardOriginal && scriptReady(value)) {
    await prepareReverseClips(value)
    value = load(input)
  }
  return value ? publicValue(value, preview) : null
}
const scriptReady = (value: StoredWorkflow) => value.stages.some(({ key, state }) => key === 'script' && state === 'done')

function startWhiteModels(value: StoredWorkflow | undefined, input: StoryboardWorkflowOperations['controller/materials/startWorkflow'][0]) {
  const options = input.whiteModel
  if (!options || !['local', 'ai'].includes(options.mode) || options.shotId !== undefined && typeof options.shotId !== 'string') {
    throw new Error('请选择有效的白模处理方式')
  }
  if (!value?.physicalCuts?.confirmed) throw new Error('请先确认原片分镜切点')
  whiteModelRuntime()
  const chosen = options.shotId === undefined ? value.shots : value.shots.filter(({ id }) => id === options.shotId)
  if (!chosen.length || chosen.some(({ sourceClip }) => !sourceClip)) throw new Error('所选镜头缺少物理切片')
  const current = value.whiteModelJob
  const sameJob = current?.options.mode === options.mode && current.options.shotId === options.shotId
  if (!input.restart && sameJob && current.pending.length) {
    clearFailedJobs(value, 'white-model:' + current.id + ':')
  } else {
    const shots = chosen.filter(({ whiteModel }) => options.shotId || input.restart || whiteModel?.mode !== options.mode)
    if (!shots.length) return value
    value.whiteModelJob = { id: randomUUID(), options: { mode: options.mode, shotId: options.shotId }, pending: shots.map(({ id }) => id) }
    for (const shot of shots) shot.whiteModelError = undefined
  }
  resetStage(value, 'whiteModel')
  value.through = 'whiteModel'
  return runner.start(value)
}

export async function startStoryboardWorkflow(input: StoryboardWorkflowOperations['controller/materials/startWorkflow'][0], preview: (file: string) => string) {
  await resolveStoryboardEpisode(input)
  const budget = input.through === 'script' ? 0 : input.budget ?? NaN
  if (input.through !== 'whiteModel' && input.through !== 'script' &&
    (!Number.isSafeInteger(budget) || budget < (input.through === 'cuts' ? 0 : 1) || budget > 10_000_000_000)) throw new Error('自动生成预算无效')
  if (input.autoSourceAssets !== undefined && (input.through !== 'script' || typeof input.autoSourceAssets !== 'boolean')) throw new Error('首版素材选项无效')
  if (input.transcribe !== undefined && (typeof input.transcribe !== 'boolean' || input.through !== 'script')) throw new Error('云端对白识别选项无效')
  if (input.analysisMode !== undefined && (input.through !== 'script' || !['frames', 'volc', 'aliyun'].includes(input.analysisMode))) throw new Error('剧情解析方式无效')
  if (input.scriptFormat !== undefined && (input.analysisMode !== 'volc' || !validDramaFormat(input.scriptFormat))) throw new Error('火山剧本格式要求无效')
  if (input.whiteModel && input.through !== 'whiteModel') throw new Error('白模处理选项无效')
  if (input.through && (input.outputId !== storyboardOriginal || !['script', 'cuts', 'whiteModel', ...pipelineStages.map(([key]) => key)].includes(input.through))) {
    throw new Error('流水线阶段无效')
  }
  const license = licensing.currentLicenseID()
  if (!license) throw new Error('请先激活工作台')
  const existing = load(input)
  if (existing && runner.current(existing.id)) return publicValue(existing, preview)
  if (input.through === 'whiteModel') return publicValue(startWhiteModels(existing, input), preview)
  const review = existing?.pipeline?.adaptationReview
  const requestedAnalysis = input.analysisMode ?? existing?.analysisMode
  const shouldUseCloud = requestedAnalysis && requestedAnalysis !== 'frames'
  if (input.through === 'adaptation') {
    if (review && !(existing?.state === 'failed' && existing.through === 'adaptation' && existing.adaptationInput?.feedback)) {
      if (!input.restart) return publicValue(existing!, preview)
      throw new Error('请在改编分镜表中提交一次人工反馈')
    }
    if (!existing?.physicalCuts || !scriptReady(existing)) throw new Error('请先完成剧本反推')
  }
  if (review && !review.confirmed && input.through && !['cuts', 'script', 'adaptation'].includes(input.through)) {
    throw new Error('请先审核并确认改编分镜表')
  }
  if (existing && existing.state !== 'idle') {
    if (existing.style !== input.style) throw new Error('当前任务已开始，请继续使用本任务的风格')
    if (input.through === 'cuts') {
      if (!existing.physicalCuts) resetPhysicalCuts(existing)
      else if (existing.stages.some(({ key, state }) => key === 'cuts' && state === 'done')) return publicValue(existing, preview)
    }
    if (existing.state === 'failed' && existing.through !== 'whiteModel' && input.through !== 'cuts' &&
      !(input.through === 'script' && (existing.through === 'cuts' || input.restart)) && existing.through !== input.through &&
      existing.stages.some(({ key, state }) => state === 'failed' && stagesThrough(existing.through).includes(key))) {
      throw new Error('请先重试本集失败的步骤')
    }
    if (input.through === 'script' && shouldUseCloud && existing.through === 'cuts' &&
      existing.physicalCuts && !existing.physicalCuts.confirmed && !existing.physicalCuts.fromAnalysis && !existing.dramaAnalysis) {
      resetPhysicalCuts(existing)
      existing.physicalCuts = undefined
    }
    if (input.restart && existing.stages.some(({ key, state }) => key === input.through && (state === 'done' || state === 'unavailable'))) {
      restartPipeline(existing, input.through!)
    }
    if (input.through === 'script' && scriptReady(existing) && !input.autoSourceAssets) return publicValue(existing, preview)
    if (input.autoSourceAssets) existing.autoSourceAssets = true
    if (input.analysisMode !== undefined && !scriptReady(existing)) {
      const format = existing.analysisMode === input.analysisMode && !input.restart && input.scriptFormat === undefined
        ? existing.scriptFormat : input.scriptFormat
      const changed = (existing.analysisMode ?? 'frames') !== input.analysisMode ||
        existing.scriptFormat?.instructions !== format?.instructions || existing.scriptFormat?.example !== format?.example
      if (changed) {
        const active = existing.cloud['drama-analysis:' + (existing.pipelineVersions?.script ?? 0)]
        if (active && !active.failed && !active.completed && !existing.dramaArchive) throw new Error('该分集已有提交中的剧情解析任务，请继续原任务')
        if (active || existing.dramaArchive || existing.analyzed.length) restartPipeline(existing, 'script')
      }
      existing.analysisMode = input.analysisMode
      existing.scriptFormat = format
    }
    if (input.transcribe === true) existing.transcribe = true
    else if (input.transcribe === false && !existing.cloud['script-speech:' + (existing.pipelineVersions?.script ?? 0)]) existing.transcribe = false
    if (input.through && !['script', 'cuts'].includes(input.through) && (existing.through !== input.through || input.restart || !existing.pipelineProject)) {
      existing.pipelineProject = readPipelineProject(input.dramaId)
    }
    existing.through = input.through
    existing.budget = Math.max(existing.budget, budget)
    if (existing.state === 'failed') clearFailedJobs(existing)
    return publicValue(runner.start(existing), preview)
  }
  const value: StoredWorkflow = { ...newStoryboardWorkflow({ dramaId: input.dramaId, outputId: input.outputId, episode: input.episode }, keyFor(input, license), input.style, budget),
    through: input.through, license, stylePreset: resolveStylePreset(license, input.style), cloud: {}, analyzed: [], images: {}, transcribe: input.transcribe,
    analysisMode: input.analysisMode, scriptFormat: input.scriptFormat, autoSourceAssets: input.autoSourceAssets,
    pipelineProject: input.through && !['script', 'cuts'].includes(input.through) ? readPipelineProject(input.dramaId) : undefined }
  return publicValue(runner.start(value), preview)
}
export async function controlStoryboardWorkflow(input: StoryboardWorkflowOperations['controller/materials/controlWorkflow'][0], preview: (file: string) => string) {
  const value = load(input)
  if (!value) throw new Error('当前分集还未开始自动生成')
  if (!['pause', 'resume', 'retry'].includes(input.action)) throw new Error('流程操作无效')
  if (value.through !== input.through) {
    if (input.through || value.through !== 'script' || runner.current(value.id) || input.action === 'pause') {
      throw new Error('请在启动该流程的页面继续操作')
    }
    value.through = undefined
  }
  if (input.action === 'pause') {
    const paused = runner.pause(value)
    whiteModelSignals.get(value.id)?.abort()
    return publicValue(paused, preview)
  }
  if (workflowInProgress(value.state)) return publicValue(value, preview)
  if (input.action === 'retry') {
    // 仅明确失败的云端作业重新报价；网络超时、下载失败沿用原作业。
    clearFailedJobs(value, value.through === 'whiteModel' ? 'white-model:' + value.whiteModelJob?.id + ':' : undefined)
    for (const stage of value.stages) if (stage.state === 'unavailable') stage.state = 'pending'
  }
  return publicValue(runner.start(value), preview)
}

function resetPhysicalCuts(value: StoredWorkflow) {
  const { dramaAnalysis, dramaArchive } = value
  restartPipeline(value, 'script')
  // The archived result describes the same original video and can be remapped to new cuts.
  value.dramaAnalysis = dramaAnalysis
  value.dramaArchive = dramaArchive
  for (const stage of value.stages) {
    if (stage.key === 'source' || pipelineStages.some(([key]) => key === stage.key)) continue
    stage.state = 'pending'
    stage.message = undefined
  }
  value.intervals = undefined
  value.shots = []
  value.images = {}
  value.preview = undefined
  value.whiteModelJob = undefined
  value.pipelineProject = undefined
}

function editableWorkflow(input: OutputEpisodeSelection & { revision: number }) {
  const value = load(input)
  if (input.outputId !== storyboardOriginal || !value) throw new Error('未找到原片分集')
  if (runner.current(value.id) || workflowInProgress(value.state)) throw new Error('等待当前处理完成后再编辑')
  if (value.revision !== input.revision) throw new Error('分集结果已更新，请重新打开后再编辑')
  return value
}

export function savePhysicalCuts(input: StoryboardWorkflowOperations['controller/materials/savePhysicalCuts'][0], preview: (file: string) => string) {
  const value = editableWorkflow(input)
  const physical = value.physicalCuts
  if (!physical) throw new Error('请先扫描原片切点')
  if (input.cuts === undefined) {
    if (!value.stages.some(({ key, state }) => key === 'cuts' && state === 'done')) throw new Error('请先完成原片分镜切割')
    physical.confirmed = true
    runner.checkpoint(value)
  } else {
    const intervals = physicalCutIntervals(physical.durationMs, input.cuts, true, physical.fromAnalysis ? 1 : undefined)
    const unchanged = new Map(value.shots.map((shot) => [`${shot.beginSeconds}:${shot.endSeconds}`, shot]))
    const images = value.images
    resetPhysicalCuts(value)
    // 保留边界没变的物理素材。新边界重新抽帧，分析结果随场次顺序重新建立。
    for (const [begin, end] of intervals) {
      const shot = unchanged.get(`${begin}:${end}`)
      if (!shot?.sourceClip) continue
      value.shots.push({ id: shot.id, atSeconds: shot.atSeconds, beginSeconds: begin, endSeconds: end, grid: shot.grid,
        sourceClip: shot.sourceClip, description: '', characters: [], views: [] })
      value.images[shot.id] = images[shot.id]!
    }
    value.intervals = intervals
    physical.cuts = [...input.cuts]
    physical.confirmed = false
    value.through = 'cuts'
    runner.start(value)
  }
  return publicValue(value, preview)
}

type WhiteModelSelection = StoryboardWorkflowOperations['controller/materials/reviewWhiteModel'][0]

function selectedWhiteModel(input: WhiteModelSelection) {
  const value = load(input)
  const shot = value?.shots.find(({ id }) => id === input.shotId)
  if (input.outputId !== storyboardOriginal || !value?.physicalCuts?.confirmed || !shot?.whiteModel || shot.whiteModel.version !== input.version) {
    throw new Error('白模已更新，请重新打开镜头')
  }
  return { value, shot, result: shot.whiteModel }
}

export function reviewWhiteModel(input: WhiteModelSelection, preview: (file: string) => string) {
  const { value, result } = selectedWhiteModel(input)
  if (runner.current(value.id)) throw new Error('请等待本集处理结束再确认白模')
  result.reviewed = true
  runner.checkpoint(value)
  return publicValue(value, preview)
}

export async function exportWhiteModel(window: BrowserWindow, input: WhiteModelSelection) {
  if (!selectedWhiteModel(input).result.reviewed) throw new Error('请先校对白模并确认可交付')
  const destination = await dialog.showOpenDialog(window, { title: '选择白模交付目录', properties: ['openDirectory', 'createDirectory'] })
  if (destination.canceled || !destination.filePaths[0]) return false
  const { value, shot, result } = selectedWhiteModel(input)
  if (!result.reviewed) throw new Error('请先校对白模并确认可交付')
  const output = await mkdtemp(path.join(destination.filePaths[0], 'white-model-' + shot.id.slice(0, 8) + '-'))
  const source = whiteModelFolder(rootFor(value), shot.id, result.version)
  const copies = await Promise.allSettled(whiteModelFiles.map((name) => copyFile(path.join(source, name), path.join(output, name))))
  if (copies.some(({ status }) => status === 'rejected')) {
    await rm(output, { recursive: true, force: true }).catch(() => undefined)
    throw new Error('白模文件导出失败，请检查目标目录后重试')
  }
  return true
}

export function saveAdaptationReview(input: StoryboardWorkflowOperations['controller/materials/saveAdaptationReview'][0], preview: (file: string) => string) {
  const value = editableWorkflow(input)
  const output = value.pipeline
  const review = output?.adaptationReview
  if (!output || !review) throw new Error('请先生成可审核的改编分镜')
  if (!value.stages.some(({ key, state }) => key === 'adaptation' && state === 'done')) throw new Error('请先完成当前改编处理')
  if (typeof input.confirm !== 'boolean' || !Array.isArray(input.rows) || input.rows.length !== output.boards.length ||
    (input.feedback !== undefined && (typeof input.feedback !== 'string' || input.feedback.length > 1200))) throw new Error('改编分镜审核数据无效')
  const edits = output.boards.map((board, index) => board.source && readAdaptationRow(input.rows[index], board.source))
  const invalid = edits.findIndex((row) => !row)
  if (invalid >= 0) throw new Error(`第 ${invalid + 1} 镜的时长、动作锚点或文本字段无效`)
  if (input.confirm && edits.some((row) => row?.issue)) throw new Error('请先处理表中的画面支撑缺口')
  const feedback = input.feedback?.trim()
  if (input.feedback !== undefined && (!feedback || input.confirm || review.confirmed || review.round !== 1 ||
    !value.adaptationInput || value.adaptationInput.feedback)) throw new Error('本集只可在首次确认前提交一次人工反馈')
  let changed = false
  for (const [index, board] of output.boards.entries()) {
    const row = edits[index]!
    if (JSON.stringify(row) === JSON.stringify(board.edit)) continue
    applyAdaptationRow(board, row)
    board.image = board.video = board.videoPrompt = undefined
    changed = true
  }
  if (changed) {
    output.adaptation = renderAdaptation(value, output.boards)
    output.preview = undefined
    for (const stage of ['stills', 'pipelineVideo', 'pipelineExport'] as const) resetStage(value, stage)
  }
  if (changed || input.confirm || feedback) review.confirmed = input.confirm
  const boardsStage = value.stages.find(({ key }) => key === 'boards')!
  boardsStage.state = review.confirmed ? 'done' : 'pending'
  if (feedback) {
    value.adaptationInput!.feedback = feedback
    resetStage(value, 'adaptation')
    value.through = 'adaptation'
    runner.start(value)
  } else runner.checkpoint(value)
  return publicValue(value, preview)
}

function resetStage(value: StoredWorkflow, key: WorkflowStage) {
  const stage = value.stages.find((item) => item.key === key)!
  stage.state = 'pending'
  stage.message = undefined
  const versions = value.pipelineVersions ??= {}
  versions[key] = (versions[key] ?? 0) + 1
}

function restartPipeline(value: StoredWorkflow, target: NonNullable<StoryboardWorkflow['through']>) {
  const affected: WorkflowStage[] = target === 'script'
    ? ['analysis', 'script', 'sourceAssets', ...pipelineStages.map(([key]) => key)]
    : target === 'pipelineVideo' ? ['pipelineVideo', 'pipelineExport']
      : target === 'adaptation' || target === 'boards' ? pipelineStages.slice(pipelineStages.findIndex(([key]) => key === target)).map(([key]) => key)
        : [target]
  const versions = value.pipelineVersions ??= {}
  for (const stage of value.stages) {
    if (!affected.includes(stage.key)) continue
    stage.state = 'pending'
    stage.message = undefined
    versions[stage.key] = (versions[stage.key] ?? 0) + 1
  }
  if (target === 'script') {
    value.analyzed = []
    value.script = ''
    value.reverseScript = undefined
    value.dramaAnalysis = undefined
    value.analysisImport = undefined
    value.dramaArchive = undefined
    value.dramaMapped = undefined
    value.dialogueEvidence = undefined
    value.reversePhase = undefined
    value.sourceAssetProgress = undefined
    value.transcribe = undefined
    value.characters = []
    for (const shot of value.shots) {
      shot.characters = []
      shot.characterEvidence = undefined
      shot.genreHint = undefined
      shot.sourceLook = undefined
      shot.location = undefined
      shot.startsScene = undefined
      shot.viewsMatchFrames = undefined
      shot.dialogue = undefined
      shot.dramaEvidence = undefined
      shot.observedProps = undefined
    }
  }
  if (affected.includes('adaptation')) value.adaptationInput = undefined
  if (!value.pipeline) return
  if (affected.includes('adaptation')) {
    value.pipeline.adaptation = undefined
    value.pipeline.adaptationSource = undefined
    value.pipeline.adaptationReview = undefined
  }
  if (affected.includes('boards')) {
    value.pipeline.boards = []
    value.pipeline.assets = []
    value.pipeline.stylePreset = undefined
  }
  if (affected.includes('artwork')) for (const asset of value.pipeline.assets) asset.image = undefined
  if (affected.includes('stills')) for (const board of value.pipeline.boards) board.image = undefined
  if (affected.includes('pipelineVideo')) for (const board of value.pipeline.boards) {
    board.video = undefined
    board.videoPrompt = undefined
  }
  if (affected.includes('pipelineExport')) value.pipeline.preview = undefined
}

function validDramaFormat(value: DramaScriptFormat) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  function valid(text: unknown, max: number) {
    return text === undefined || typeof text === 'string' && (text === '' || !!text.trim()) && !text.includes('\0') && [...text].length <= max
  }
  return Boolean(value.instructions || value.example) && valid(value.instructions, 4096) && valid(value.example, 16384)
}

export async function exportDramaAnalysis(window: BrowserWindow, input: OutputEpisodeSelection) {
  const value = load(input)
  if (!value?.dramaArchive) throw new Error('当前分集暂无剧情解析产物')
  const name = path.parse(value.episode).name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
  const destination = await dialog.showSaveDialog(window, { title: '导出剧情解析资料', defaultPath: name + '-剧情解析.tar.gz',
    filters: [{ name: '剧情解析压缩包', extensions: ['gz'] }] })
  if (destination.canceled || !destination.filePath) return false
  const current = load(input)
  if (!current || current.license !== value.license || current.dramaArchive !== value.dramaArchive) throw new Error('剧情解析资料已更新，请重新导出')
  await copyFile(path.join(rootFor(current), current.dramaArchive), destination.filePath)
  return true
}

export async function exportPipelineVideo(window: BrowserWindow, input: OutputEpisodeSelection) {
  const value = load(input)
  if (!value?.pipeline?.preview || input.outputId !== storyboardOriginal || runner.current(value.id)) throw new Error('请先完成成片合成')
  const project = readPipelineProject(input.dramaId)
  const name = `${project.title}-${path.parse(value.episode).name}.mp4`.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
  const destination = await dialog.showSaveDialog(window, { title: '保存成片', defaultPath: name, filters: [{ name: 'MP4 视频', extensions: ['mp4'] }] })
  if (destination.canceled || !destination.filePath) return null
  const latest = load(input)
  if (!latest?.pipeline?.preview || latest.pipeline.preview !== value.pipeline.preview || runner.current(latest.id)) throw new Error('成片已更新，请重新导出')
  await copyFile(path.join(rootFor(latest), latest.pipeline.preview), destination.filePath)
  const current = load(input)
  if (current?.license === latest.license && current.pipeline) {
    current.pipeline.exports++
    runner.checkpoint(current)
    return current.pipeline.exports
  }
  return latest.pipeline.exports + 1
}

function clearFailedJobs(value: StoredWorkflow, prefix?: string) {
  for (const [key, work] of Object.entries(value.cloud)) {
    if (!(prefix ? key.startsWith(prefix) : !key.startsWith('white-model:'))) continue
    if (work.failed) delete value.cloud[key]
    else if (work.observationStopped) work.resumeObservation = true
  }
}

export function listStoryboardWorkflows(dramaId?: string,
  assetDetails?: StoryboardWorkflowOperations['controller/materials/listWorkflows'][0]['assetDetails']): WorkflowSummary[] {
  if (dramaId !== undefined && (typeof dramaId !== 'string' || !getLibraryDrama(dramaId))) throw new Error('找不到这部剧')
  const license = licensing.currentLicenseID()
  if (!license) return []
  restoreStoryboardQueue()
  const query = "SELECT value FROM storyboard_workflow WHERE json_extract(value, '$.license') = ?"
  const rows = dramaId === undefined ? storage().prepare(query).all(license) : storage().prepare(query + ' AND drama_id = ?').all(license, dramaId)
  return rows.map((row) => JSON.parse(String(row.value)) as StoredWorkflow).filter((value) =>
    dramaId !== undefined || value.outputId === storyboardOriginal && (value.through === 'script' || scriptReady(value))).map((stored) => {
    const value = runner.current(stored.id) ?? prepareStoredWorkflow(stored)
    if (dramaId === undefined) {
      const library = getLibraryDrama(value.dramaId)?.drama
      const cards = value.reverseScript?.cards?.flatMap(({ shots }) => shots)
      const analyzed = new Set(value.analyzed)
      const includeAssetDetails = assetDetails?.dramaId === value.dramaId && assetDetails.episode === value.episode
      const summary = summarizeWorkflow(value)
      return { ...summary, sourceAssetProgress: includeAssetDetails ? value.sourceAssetProgress : summary.sourceAssetProgress,
        projectTitle: library?.outputTitle || library?.name, queuePosition: runner.position(value.id),
        reverseProgress: { phase: value.reversePhase, cutsTotal: value.intervals?.length,
          analyzedShots: value.shots.filter(({ id }) => analyzed.has(id)).length, sceneCount: value.reverseScript?.scenes.length,
          dialogueCount: value.reverseScript?.cues.length, clipsReady: cards?.filter(({ clip }) => clip).length, clipsTotal: cards?.length } }
    }
    const sourceProfile = value.outputId === storyboardOriginal && scriptReady(value) ? episodeSourceProfile(value) : undefined
    return { ...summarizeWorkflow(value), sourceProfile, queuePosition: runner.position(value.id) }
  })
}
