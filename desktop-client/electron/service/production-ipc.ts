import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, mkdtemp, realpath, rm, statfs, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { app, ipcMain, shell } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { canRetryTranscode, draftMaxEpisodes } from '../../shared/production'
import type { DraftCloudQuote, DraftCloudSelection, MediaOperations, ProductionDramaResult, ProductionEpisodeResult, ProductionKind, ProductionRun } from '../../shared/production'
import type { Authorization, Wallet } from '../../shared/licensing'
import { materialLabels, type MaterialKind } from '../../shared/materials'
import type { IPCResult, Preferences } from '../../shared/settings'
import { getLibraryDrama } from './drama-library-store'
import { prepareDraftAssets, processDraftMedia, quoteDraftJob, submitDraftJob, summarizeDraftQuotes } from './draft-cloud'
import type { DraftCloudJob } from './draft-cloud'
import { createEpisodeDraft } from './jianying-draft'
import { licensing } from './license-session'
import { materialOutputId, startMaterialRun, waitMaterialRun } from './materials-ipc'
import { locateDraftInputs, readDrama } from './media-ipc'
import { cancelIncompleteTask, createProductionTask, issueEpisodePermit, productionRequest } from './production-cloud'
import type { CloudTask } from './production-cloud'
import { decodeVideo, fileDigest, probeVideo } from './production-media'
import { database, getPreferences } from './settings-store'
import { planTranscode, transcodeEpisode } from './transcode'
import type { SourceSpan, SourceVideo } from './transcode'
import { TranscodePause } from './transcode-pause'
import { createVideoProcessor, type VideoProcessor } from './video-processing'

type Channel = Extract<keyof MediaOperations, `controller/production/${string}`>
type Candidate = { id: string; name: string; title: string; directory: string; episodes: string[] }
type Artifact = { bytes: number; sha256: string; output: string; notes?: string[] }
type PlannedEpisode = { result: ProductionEpisodeResult; fingerprint: string; duration: number; process: (signal: AbortSignal) => Promise<Artifact> }
type DraftPreparation = {
  candidate: Candidate; task: CloudTask; configHash: string; episodes: { source: SourceVideo; jobs: DraftCloudJob[] }[]
}
type PreparedBatch = { license: string; quote: DraftCloudQuote; drafts: DraftPreparation[]; timer: ReturnType<typeof setTimeout> }
type StartPlan = { candidates: Candidate[]; retrySource?: ProductionRun }

const idPattern = /^[0-9a-f]{64}$/
const filenamePattern = /^[^<>:"/\\|?*\p{Cc}]+$/u
const busy = (state: ProductionRun['state']) => state === 'waiting' || state === 'working'
const reason = (error: unknown) => error instanceof Error ? error.message : '媒体处理失败'
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const folderKey = (folder: string) => process.platform === 'win32' ? folder.toLowerCase() : folder
const safeTitle = (title: string) => [...title.replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ').trim().replace(/[. ]+$/, '')].slice(0, 90).join('') || '剪映草稿'

function saveRun(run: ProductionRun, licenseID: string) {
  run.updatedAt = new Date().toISOString()
  database().prepare(`INSERT INTO production_run (id, license_id, updated_at, state_json) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at, state_json=excluded.state_json`).run(run.id, licenseID, run.updatedAt, JSON.stringify(run))
}

function listRuns(licenseID?: string): ProductionRun[] {
  if (!licenseID) return []
  return database().prepare('SELECT state_json FROM production_run WHERE license_id=? ORDER BY updated_at DESC LIMIT 100')
    .all(licenseID).map(({ state_json }) => JSON.parse(String(state_json)) as ProductionRun)
}

function findRun(license: string, id: string): ProductionRun | undefined {
  const row = database().prepare('SELECT state_json FROM production_run WHERE license_id=? AND id=?').get(license, id)
  return row ? JSON.parse(String(row.state_json)) as ProductionRun : undefined
}

function finishDrama(drama: ProductionDramaResult) {
  const completed = drama.episodes.filter(({ state }) => state === 'succeeded').length
  const issues = drama.episodes.some(({ state, message }) => state !== 'succeeded' || message?.includes('失败'))
  drama.state = completed ? (issues || drama.message ? 'partial' : 'succeeded') : 'failed'
}

function finishRun(run: ProductionRun) {
  delete run.pauseState
  run.state = run.dramas.every(({ state }) => state === 'succeeded') ? 'succeeded' :
    run.dramas.every(({ state }) => state === 'failed') ? 'failed' : 'partial'
}

function interruptRun(run: ProductionRun, message: string) {
  for (const drama of run.dramas.filter(({ state }) => busy(state))) {
    drama.message = message
    for (const episode of drama.episodes.filter(({ state }) => busy(state))) Object.assign(episode, { state: 'failed', message })
    finishDrama(drama)
  }
  finishRun(run)
}

function titleOf(input: unknown): string {
  const title = typeof input === 'string' ? input.trim() : ''
  if (!title || [...title].length > 90 || !filenamePattern.test(title) || /[. ]$/.test(title) ||
      /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(title)) {
    throw new Error('请为每部剧填写有效的新剧名，最多 90 字，不能包含路径字符或系统保留名称')
  }
  return title
}

async function inspectFile(directory: string, name: string, signal: AbortSignal): Promise<SourceVideo> {
  const file = path.join(directory, name)
  const digest = await fileDigest(file, signal)
  const info = await probeVideo(file, signal)
  await decodeVideo(file, false, signal)
  return { file, name, ...digest, ...info }
}

async function checkSpace(directory: string, required: number) {
  const stats = await statfs(directory).catch(() => undefined)
  if (!stats) throw new Error('无法读取目标磁盘的可用空间')
  if (stats.bsize * stats.bavail < required) throw new Error(`目标磁盘空间不足，预计需要 ${(required / 1024 ** 3).toFixed(2)} GB`)
}

async function reserveOutput(root: string, title: string, runID: string) {
  const category = path.join(root, '转码成片')
  await mkdir(category, { recursive: true })
  let directory = path.join(category, title)
  try {
    await mkdir(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    directory = path.join(category, `${title} (${runID.slice(0, 8)})`)
    await mkdir(directory)
  }
  return directory
}

function mediaSize(source: SourceVideo[]) {
  const bytes = source.reduce((sum, item) => sum + item.bytes, 0)
  const seconds = source.reduce((sum, item) => sum + item.seconds, 0)
  return Math.max(bytes * 2, seconds * 1_500_000) + 64 * 1024 ** 2
}

async function runEpisodes(plans: PlannedEpisode[], concurrency: number, auth: Authorization, kind: ProductionKind, title: string,
  config: unknown, batchSignal: AbortSignal, update: () => void,
  options: { existing?: Pick<DraftPreparation, 'task' | 'configHash'>; pause?: TranscodePause } = {}) {
  if (!plans.length) return
  batchSignal.throwIfAborted()
  const license = auth.license.license_id
  const { existing, pause } = options
  const configHash = existing?.configHash ?? hash(config)
  const createTask = () => createProductionTask(license, kind, title, configHash, plans.map(({ fingerprint, duration }) => ({
    input_fingerprint: fingerprint, duration_ms: Math.max(1, Math.round(duration * 1000)),
  })))
  const task = existing?.task ?? await (pause ? pause.run(createTask) : createTask())
  let index = 0
  let incomplete = false
  async function processNext() {
    const plan = plans[index]
    if (!plan) return
    const item = index++
    const result = plan.result
    result.state = 'working'
    update()
    let permit
    let artifact: Artifact | undefined
    try {
      permit = await issueEpisodePermit(auth, kind, task.task_id, task.episodes[item]!, configHash, batchSignal)
      permit.signal.throwIfAborted()
      artifact = await plan.process(permit.signal)
      Object.assign(result, { state: 'succeeded', output: artifact.output, message: artifact.notes?.join('；') || undefined })
    } catch (error) {
      Object.assign(result, { state: 'failed', message: reason(error) })
    }
    try {
      if (permit) await permit.finish(artifact)
      else incomplete = true
    } catch (error) {
      incomplete = true
      result.message = [result.message, '云端状态同步失败：' + reason(error)].filter(Boolean).join('；')
    }
    update()
  }
  const workers = await Promise.allSettled(Array.from({ length: Math.min(concurrency, plans.length) }, async () => {
    while (!batchSignal.aborted && index < plans.length) {
      if (pause) await pause.run(processNext)
      else await processNext()
    }
  }))
  const rejected = workers.find((worker) => worker.status === 'rejected')
  if (incomplete || rejected || batchSignal.aborted) await cancelIncompleteTask(license, task.task_id).catch(() => undefined)
  if (rejected) throw rejected.reason
  batchSignal.throwIfAborted()
}

/** 深度处理：对源视频先走一次云端去字幕，再把清理后的素材交给本地转码。 */
async function prepareDeepProcessedSources(sources: SourceVideo[], title: string, auth: Authorization, signal: AbortSignal,
  onStage: (stage: string) => void): Promise<{ sources: SourceVideo[]; staging: string; notes: string[] }> {
  const license = auth.license.license_id
  const configHash = hash({ workflow: 'transcode-deep-cleanup', version: 1 })
  const task = await createProductionTask(license, 'draft', `[预处理] ${[...title].slice(0, 100).join('')}`, configHash,
    sources.map((source) => ({ input_fingerprint: source.sha256, duration_ms: Math.max(1, Math.round(source.seconds * 1000)) })))
  const jobsBySource: DraftCloudJob[][] = []
  let staging: string | undefined
  try {
    onStage('正在提交云端去字幕预处理')
    for (const [index, source] of sources.entries()) {
      jobsBySource.push(await prepareDraftAssets(license, task, index, source, { deepProcessing: true, speechToText: false }, signal))
    }
    const jobs = jobsBySource.flat()
    for (const job of jobs) await quoteDraftJob(license, task.task_id, job)
    const amount = jobs.reduce((sum, job) => sum + (job.quote?.amount ?? 0), 0)
    const wallets = await productionRequest<Wallet[]>(license, 'wallets')
    if (amount > (wallets.find((wallet) => wallet.unit === 'cny_micros')?.available ?? 0)) {
      throw new Error('AI 余额不足，请充值后重新发起转码')
    }
    for (const job of jobs) await submitDraftJob(license, task.task_id, job)
    staging = await mkdtemp(path.join(os.tmpdir(), 'workbench-deep-transcode-'))
    const prepared: SourceVideo[] = []
    const notes: string[] = []
    for (const [index, source] of sources.entries()) {
      signal.throwIfAborted()
      onStage(`云端去字幕预处理 ${index + 1}/${sources.length}`)
      const target = path.join(staging, `${index + 1}${path.extname(source.file).toLowerCase()}`)
      await processDraftMedia(license, source, jobsBySource[index]!, signal, async (media, _visible, issues) => {
        notes.push(...issues)
        await copyFile(media.file, target)
        return media
      })
      prepared.push({ ...source, file: target, ...await fileDigest(target, signal), ...await probeVideo(target, signal) })
    }
    return { sources: prepared, staging, notes }
  } catch (error) {
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    await cancelIncompleteTask(license, task.task_id).catch(() => undefined)
    throw error
  }
}

const materialOptions = [
  { key: 'aiIntro', kind: 'synopsis' },
  { key: 'costImage', kind: 'cost' },
  { key: 'processImage', kind: 'storyboard' },
  { key: 'poster', kind: 'poster' },
] as const satisfies readonly { key: keyof Preferences; kind: MaterialKind }[]

/** 转码完成后按设置中的勾选自动生成材料，失败只记录到当前剧目，不影响已完成的成片。 */
async function generateSelectedMaterials(drama: ProductionDramaResult, outputDirectory: string, prefs: Preferences,
  signal: AbortSignal, pause: TranscodePause, onStage: (stage: string) => void, onIssue: (message: string) => void) {
  const selected = materialOptions.filter(({ key }) => prefs[key] === true)
  if (!selected.length) return
  const outputId = materialOutputId(outputDirectory)
  for (const { kind } of selected) await pause.run(async () => {
    signal.throwIfAborted()
    const label = materialLabels[kind]
    try {
      onStage(`正在生成${label}`)
      const run = await startMaterialRun({ dramaId: drama.id, outputId, kind })
      const result = await waitMaterialRun(run.id, signal, (current) => {
        onStage(current.state === 'working' ? `正在生成${label}（等待云端）` : `${label}${current.state === 'done' ? '已生成' : '已结束'}`)
      })
      if (result.state === 'failed' || result.state === 'partial') {
        onIssue(`${label}${result.state === 'partial' ? '部分生成' : '生成失败'}：${result.message || '请稍后单独重试'}`)
      }
    } catch (error) {
      if (signal.aborted) throw error
      onIssue(`${label}生成异常：${reason(error)}`)
    }
  })
}

async function runTranscode(candidate: Candidate, drama: ProductionDramaResult, runID: string, prefs: Preferences, auth: Authorization,
  signal: AbortSignal, video: VideoProcessor, pause: TranscodePause, update: () => void) {
  const issues: string[] = []
  const setStage = (stage?: string) => { drama.stage = stage; update() }
  const addIssue = (message: string) => {
    if (!message || issues.includes(message)) return
    issues.push(message)
    drama.message = issues.join('；')
    update()
  }
  const inspected: SourceVideo[] = []
  for (const name of candidate.episodes) {
    try {
      inspected.push(await pause.run(() => inspectFile(candidate.directory, name, signal)))
    } catch (error) {
      throw new Error(`${name} 预检失败：${reason(error)}`, { cause: error })
    }
  }
  const root = await realpath(prefs.outputDir)
  const rootKey = folderKey(root)
  const sourceKey = folderKey(candidate.directory)
  if (rootKey === folderKey(path.dirname(candidate.directory)) || rootKey === sourceKey || rootKey.startsWith(sourceKey + path.sep)) {
    throw new Error('默认输出目录须与工作目录和原始素材目录分开')
  }
  await checkSpace(root, mediaSize(inspected))

  let sources = inspected
  let deepStaging: string | undefined
  if (prefs.deepProcessing) {
    const prepared = await pause.run(() => prepareDeepProcessedSources(inspected, candidate.title, auth, signal, setStage))
    sources = prepared.sources
    deepStaging = prepared.staging
    for (const note of prepared.notes) addIssue(note)
    await checkSpace(root, mediaSize(sources))
  }

  setStage('正在规划分集')
  const total = sources.reduce((sum, source) => sum + source.seconds, 0)
  if (Math.ceil(total / prefs.episodeSeconds) > 200) throw new Error('预计成片超过 200 集，请拆分素材后分批转码')
  const timeline = planTranscode(sources, prefs.episodeSeconds)
  const first = sources[0]!
  const even = (value: number) => Math.max(2, value - value % 2)
  const dimensions: [number, number] = prefs.preset === 'source' ? [even(first.width), even(first.height)] :
    first.width === first.height ? [1080, 1080] : first.width > first.height ? [1920, 1080] : [1080, 1920]
  const config = {
    dimensions, preset: prefs.preset, episodeSeconds: prefs.episodeSeconds,
    videoDecoding: prefs.videoDecoding, videoEncoding: prefs.videoEncoding,
    burnTitle: prefs.burnTitle, aiNotice: prefs.aiNotice, deepProcessing: prefs.deepProcessing,
  }
  const staging = await mkdtemp(path.join(root, '.workbench-transcode-'))
  let directory: string | undefined
  let reserve: Promise<string> | undefined
  const records = new Map<string, { sha256: string; bytes: number }>()
  async function target() {
    directory = await reserveOutput(root, candidate.title, runID)
    await writeFile(path.join(directory, '.vkhbug_output'), JSON.stringify({
      generator: 'drama-workbench', sourceId: candidate.id, sourceName: candidate.name, outputTitle: candidate.title,
    }), { flag: 'wx' })
    drama.draftInputId = createHash('sha256').update(directory).digest('hex')
    return directory
  }
  function planned(spans: SourceSpan[], i: number): PlannedEpisode {
    const name = `第${String(i + 1).padStart(2, '0')}集.mp4`
    const length = spans.reduce((sum, span) => sum + span.length, 0)
    return {
      result: { name, state: 'waiting' }, duration: length / 1_000_000,
      fingerprint: hash(spans.map(({ source, start, length }) => [source.sha256, start, length])),
      async process(permitSignal) {
        const output = await (reserve ??= target())
        const temp = path.join(staging, String(i + 1))
        await mkdir(temp)
        if (prefs.burnTitle || prefs.aiNotice) {
          await copyFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts', 'msyh.ttc'), path.join(temp, 'font.ttc'))
        }
        const artifact = await transcodeEpisode(spans, output, name, temp, candidate.title, dimensions, prefs, permitSignal, video)
        records.set(name, { bytes: artifact.bytes, sha256: artifact.sha256 })
        return artifact
      },
    }
  }
  const plans = timeline.map(planned)
  drama.episodes = plans.map(({ result }) => result)
  setStage('正在逐集转码')
  try {
    await runEpisodes(plans, prefs.concurrency, auth, 'transcode', candidate.title, config, signal, update, { pause })
    if (directory) {
      await generateSelectedMaterials(drama, directory, prefs, signal, pause, setStage, addIssue)
    }
  } finally {
    try {
      if (directory) {
        await writeFile(path.join(directory, '.workbench-transcode.json'), JSON.stringify({
          version: 1, sourceName: candidate.name, title: candidate.title, config, episodes: plans.map(({ result }, i) => ({
            ...result, output: result.output ? result.name : undefined, artifact: records.get(result.name),
            spans: timeline[i]!.map(({ source, start, length }) => ({ file: source.name, sha256: source.sha256, start, length })),
          })),
        }, null, 2), { flag: 'wx' })
      }
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
      if (deepStaging) await rm(deepStaging, { recursive: true, force: true }).catch(() => undefined)
      setStage(undefined)
    }
  }
}

async function runDraft(candidate: Candidate, drama: ProductionDramaResult, prefs: Preferences, auth: Authorization,
  signal: AbortSignal, video: VideoProcessor, update: () => void, prepared?: DraftPreparation) {
  const root = await realpath(prefs.draftDir)
  const plans: PlannedEpisode[] = []
  const sources: SourceVideo[] = []
  const names = new Set<string>()
  for (const [i, result] of drama.episodes.entries()) {
    signal.throwIfAborted()
    try {
      const ready = prepared?.episodes[i]
      const source = ready?.source ?? await inspectFile(candidate.directory, result.name, signal)
      const stem = path.parse(result.name).name
      const parsed = Number(stem.match(/第\s*(\d{1,5})\s*[集话]/)?.[1] ?? stem.match(/^0*(\d{1,5})(?:\D|$)/)?.[1])
      const number = parsed > 0 ? parsed : i + 1
      const title = `${safeTitle(candidate.title)} 第${String(number).padStart(2, '0')}集`
      const base = names.has(title) ? `${title} (${i + 1})` : title
      names.add(title)
      sources.push(source)
      plans.push({ result, fingerprint: source.sha256, duration: source.seconds, async process(permitSignal) {
        const prior = await lstat(path.join(root, base)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
        const folder = prior ? `${base} (${randomUUID().slice(0, 8)})` : base
        if (!ready?.jobs.length) return createEpisodeDraft(source, root, title, folder, permitSignal, video)
        result.message = '正在等待云端处理结果'
        update()
        return processDraftMedia(auth.license.license_id, source, ready.jobs, permitSignal, async (media, visible, notes) => {
          result.message = '正在写入剪映草稿'
          update()
          const artifact = await createEpisodeDraft(media, root, title, folder, permitSignal, video, visible)
          return { ...artifact, notes: [...notes, ...artifact.notes] }
        })
      } })
    } catch (error) {
      Object.assign(result, { state: 'failed', message: reason(error) })
    }
  }
  await checkSpace(root, mediaSize(sources))
  await runEpisodes(plans, 1, auth, 'draft', [...candidate.title].slice(0, 120).join(''), { layout: 'draft-v1', deepProcessing: false }, signal, update, { existing: prepared })
}

async function resolveDraftSelection(prefs: Preferences, input: Pick<DraftCloudSelection, 'dramas'>): Promise<Candidate[]> {
  if (!Array.isArray(input?.dramas) || !input.dramas.length || input.dramas.length > 100) throw new Error('请选择要生成的剧目')
  const available = new Map((await locateDraftInputs(prefs.workDir, prefs.outputDir)).map((item) => [item.id, item]))
  return input.dramas.map((selection) => {
    const item = available.get(selection?.id)
    if (!item || !Array.isArray(selection.episodes) || !selection.episodes.length || selection.episodes.length > draftMaxEpisodes) {
      throw new Error(`每部剧请选择 1 至 ${draftMaxEpisodes} 集可用成片`)
    }
    const checked = new Set(selection.episodes)
    const ordered = item.episodes.filter(({ name }) => checked.has(name)).map(({ name }) => name)
    if (ordered.length !== selection.episodes.length) throw new Error(`${item.name} 的分集已变化，请重新扫描`)
    available.delete(item.id)
    return { id: item.id, name: item.name, title: item.outputTitle || item.name, directory: item.directory, episodes: ordered }
  })
}

type ActiveRun = { controller: AbortController; dramas: Set<string>; license: string; runID?: string }

export function registerProductionIpc(window: BrowserWindow) {
  const channels: Channel[] = []
  // 进行中的制作按剧目占位。一部剧未结束时只拒绝这一部，其他剧目和报价可以继续。
  const activeRuns = new Set<ActiveRun>()
  const transcodes = new Map<string, { run: ProductionRun; license: string; pause: TranscodePause }>()
  let quoting = false
  let preparedBatch: PreparedBatch | undefined
  const onClose = () => {
    for (const run of activeRuns) run.controller.abort(new Error('工作台已关闭，本次处理中断'))
    if (preparedBatch) void discardQuote(preparedBatch)
  }

  function dramaBusy(id: string) {
    for (const run of activeRuns) if (run.dramas.has(id)) return true
    return false
  }

  function interruptUnownedTranscode(license: string | undefined) {
    for (const run of activeRuns) {
      if (run.license && run.license !== license) run.controller.abort(new Error('任务授权已切换，本次转码中断'))
    }
  }

  async function discardQuote(batch: PreparedBatch) {
    if (preparedBatch !== batch) return
    preparedBatch = undefined
    clearTimeout(batch.timer)
    await Promise.allSettled(batch.drafts.map(({ task }) => cancelIncompleteTask(batch.license, task.task_id)))
  }

  function handle<C extends Channel>(channel: C, action: (input: MediaOperations[C][0]) => MediaOperations[C][1] | Promise<MediaOperations[C][1]>) {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, input: MediaOperations[C][0]): Promise<IPCResult<MediaOperations[C][1]>> => {
      const request_id = randomUUID()
      if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
        return { request_id, error: { message: '该窗口无权执行制作任务' } }
      }
      try { return { request_id, data: await action(input) } } catch (error) { return { request_id, error: { message: reason(error) } } }
    })
    channels.push(channel)
  }

  async function start(kind: ProductionKind, resolve: (prefs: Preferences, license: string) => Promise<StartPlan>, batch?: PreparedBatch): Promise<ProductionRun> {
    interruptUnownedTranscode(licensing.currentLicenseID())
    const active = new AbortController()
    const current: ActiveRun = { controller: active, dramas: new Set(), license: '' }
    try {
      const prefs = getPreferences().values
      const video = createVideoProcessor(prefs, active.signal)
      const auth = await licensing.run(() => licensing.status())
      if (auth?.license.state !== 'active') throw new Error('请先激活有效授权，再开始制作')
      active.signal.throwIfAborted()
      const license = auth.license.license_id
      if (batch && (batch !== preparedBatch || batch.license !== license || Date.parse(batch.quote.expiresAt) <= Date.now())) {
        throw new Error('报价已失效或授权已切换，请重新获取报价')
      }
      const { candidates, retrySource } = await resolve(prefs, license)
      const busyDrama = candidates.find(({ id }) => dramaBusy(id))
      if (busyDrama) throw new Error(`${busyDrama.title} 已有制作任务正在处理，其他剧目可以继续`)
      for (const candidate of candidates) current.dramas.add(candidate.id)
      current.license = license
      activeRuns.add(current)
      active.signal.throwIfAborted()
      if (license !== licensing.currentLicenseID() || batch && (batch !== preparedBatch || Date.parse(batch.quote.expiresAt) <= Date.now())) {
        throw new Error('授权已切换或报价已失效，请重新提交')
      }
      const run: ProductionRun = { id: randomUUID(), kind, state: 'waiting', updatedAt: '', dramas: candidates.map((item) => ({
        id: item.id, name: item.title, state: 'waiting', episodes: (kind === 'draft' ? item.episodes : []).map((name) => ({ name, state: 'waiting' })),
      })) }
      const update = () => saveRun(run, license)
      if (retrySource) {
        const ids = new Set(candidates.map(({ id }) => id))
        for (const drama of retrySource.dramas) if (ids.has(drama.id)) drama.retryRunId = run.id
        const db = database()
        db.exec('BEGIN IMMEDIATE')
        try {
          saveRun(retrySource, license)
          update()
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      } else update()
      const pause = kind === 'transcode' ? new TranscodePause(active.signal, (state) => {
        const previous = run.pauseState
        run.pauseState = state
        try {
          update()
        } catch (error) {
          run.pauseState = previous
          active.abort(error)
          throw error
        }
      }) : undefined
      current.runID = run.id
      if (pause) transcodes.set(run.id, { run, license, pause })
      if (batch) {
        clearTimeout(batch.timer)
        preparedBatch = undefined
      }
      void (async () => {
        run.state = 'working'
        if (batch) {
          update()
          // Submit all accepted quotes before starting the serial local draft generation.
          for (const { task, episodes } of batch.drafts) {
            for (const { jobs } of episodes) for (const job of jobs) {
              active.signal.throwIfAborted()
              try {
                await submitDraftJob(license, task.task_id, job)
              } catch (error) {
                job.issue = reason(error)
              }
            }
          }
        }
        for (const [i, drama] of run.dramas.entries()) {
          if (pause) await pause.checkpoint()
          active.signal.throwIfAborted()
          drama.state = 'working'
          update()
          try {
            const candidate = candidates[i]!
            if (pause) await runTranscode(candidate, drama, run.id, prefs, auth, active.signal, video, pause, update)
            else await runDraft(candidate, drama, prefs, auth, active.signal, video, update, batch?.drafts[i])
          } catch (error) {
            drama.message = reason(error)
            for (const episode of drama.episodes.filter(({ state }) => busy(state))) Object.assign(episode, { state: 'failed', message: drama.message })
          }
          finishDrama(drama)
          update()
        }
        finishRun(run)
        update()
      })().catch((error: unknown) => {
        interruptRun(run, reason(error))
        update()
      }).finally(() => {
        transcodes.delete(run.id)
        activeRuns.delete(current)
      }).catch((error: unknown) => console.error('保存制作任务状态失败', error))
      return run
    } catch (error) {
      activeRuns.delete(current)
      throw error
    }
  }

  async function resolveTranscodeSelection(prefs: Preferences, input: MediaOperations['controller/production/startTranscode'][0]) {
    if (!Array.isArray(input?.dramas) || !input.dramas.length || input.dramas.length > 100) throw new Error('请选择 1 至 100 部剧')
    // 深度处理与制作材料都按「转码设置」里的开关执行，不再要求用户手动关闭后重试。
    const root = await realpath(prefs.workDir)
    const titles = new Set<string>()
    const ids = new Set<string>()
    const candidates: Candidate[] = []
    for (const selection of input.dramas) {
      if (!selection || typeof selection.id !== 'string' || !idPattern.test(selection.id) || ids.has(selection.id)) throw new Error('所选剧目无效，请重新扫描')
      const record = getLibraryDrama(selection.id)
      if (!record?.drama.available || folderKey(record.directory) !== folderKey(root)) throw new Error('所选剧目已移出工作目录，请重新扫描')
      const title = titleOf(selection.title)
      if (titles.has(title.toLowerCase())) throw new Error(`本批次的新剧名重复：${title}`)
      const directory = path.join(root, record.drama.name)
      if (!(await lstat(directory).catch(() => undefined))?.isDirectory()) throw new Error(`${record.drama.name} 的素材目录已移除`)
      const scanned = await readDrama(directory)
      if (scanned.error || !scanned.episodes.length) throw new Error(`${record.drama.name} 的分集不可用`)
      if (JSON.stringify(scanned.episodes) !== JSON.stringify(record.drama.episodes)) throw new Error(`${record.drama.name} 的分集清单已变化，请重扫后确认`)
      candidates.push({ id: selection.id, name: record.drama.name, title, directory, episodes: scanned.episodes.map(({ name }) => name) })
      titles.add(title.toLowerCase())
      ids.add(selection.id)
    }
    return candidates
  }

  handle('controller/production/startTranscode', (input) => start('transcode', async (prefs) => ({
    candidates: await resolveTranscodeSelection(prefs, input),
  })))

  handle('controller/production/controlTranscode', (input): true => {
    const current = transcodes.get(input?.id)
    if (!current || current.run.id !== input?.id || current.license !== licensing.currentLicenseID() ||
      !busy(current.run.state) || input.dramaId !== undefined && !current.run.dramas.some(({ id, state }) => id === input.dramaId && state === 'working')) {
      throw new Error('该转码任务当前不可暂停或继续')
    }
    if (input.action === 'pause') current.pause.pause()
    else if (input.action === 'resume') current.pause.resume()
    else throw new Error('无效的转码操作')
    return true
  })

  handle('controller/production/retryTranscode', (input) => start('transcode', async (prefs, license) => {
    const retrySource = typeof input?.id === 'string' ? findRun(license, input.id) : undefined
    if (retrySource?.kind !== 'transcode' || busy(retrySource.state)) throw new Error('该转码任务当前不可重试')
    const dramas = retrySource.dramas.filter((drama) =>
      (input.dramaId === undefined || drama.id === input.dramaId) && canRetryTranscode(drama))
    if (!dramas.length) throw new Error('没有可重试的失败剧目')
    const candidates = await resolveTranscodeSelection(prefs, { dramas: dramas.map(({ id, name }) => ({ id, title: name })) })
    return { candidates, retrySource }
  }))

  handle('controller/production/startDraft', (input) => start('draft', async (prefs) => {
    if (input?.deepProcessing !== false) throw new Error('云端处理须先获取报价并确认')
    return { candidates: await resolveDraftSelection(prefs, input) }
  }))

  handle('controller/production/quoteDraft', async (input) => {
    interruptUnownedTranscode(licensing.currentLicenseID())
    if (quoting) throw new Error('已有报价正在生成，其他制作可以继续')
    if (typeof input?.deepProcessing !== 'boolean' || typeof input.speechToText !== 'boolean' || !input.deepProcessing && !input.speechToText) {
      throw new Error('请先选择云端去字幕或语音识别')
    }
    quoting = true
    const active = new AbortController()
    const current: ActiveRun = { controller: active, dramas: new Set(), license: '' }
    const drafts: DraftPreparation[] = []
    let license = ''
    try {
      if (preparedBatch) await discardQuote(preparedBatch)
      const prefs = getPreferences().values
      const root = await realpath(prefs.draftDir)
      const candidates = await resolveDraftSelection(prefs, input)
      const busyDrama = candidates.find(({ id }) => dramaBusy(id))
      if (busyDrama) throw new Error(`${busyDrama.title} 已有制作任务正在处理，其他剧目可以继续`)
      for (const candidate of candidates) current.dramas.add(candidate.id)
      activeRuns.add(current)
      const auth = await licensing.run(() => licensing.status())
      if (auth?.license.state !== 'active') throw new Error('请先激活有效授权，再开始制作')
      license = auth.license.license_id
      current.license = license
      const options = { deepProcessing: input.deepProcessing, speechToText: input.speechToText }
      const configHash = hash({ layout: 'draft-v1', ...options })
      for (const candidate of candidates) {
        const sources = []
        for (const name of candidate.episodes) sources.push(await inspectFile(candidate.directory, name, active.signal))
        await checkSpace(root, mediaSize(sources))
        const task = await createProductionTask(license, 'draft', [...candidate.title].slice(0, 120).join(''), configHash,
          sources.map((source) => ({ input_fingerprint: source.sha256, duration_ms: Math.max(1, Math.round(source.seconds * 1000)) })))
        const draft: DraftPreparation = { candidate, task, configHash, episodes: [] }
        drafts.push(draft)
        for (const [i, source] of sources.entries()) {
          draft.episodes.push({ source, jobs: await prepareDraftAssets(license, task, i, source, options, active.signal) })
        }
      }
      for (const { task, episodes } of drafts) for (const { jobs } of episodes) for (const job of jobs) {
        active.signal.throwIfAborted()
        await quoteDraftJob(license, task.task_id, job)
      }
      const quote = summarizeDraftQuotes(drafts.flatMap(({ episodes }) => episodes.flatMap(({ jobs }) => jobs)))
      const wallets = await productionRequest<Wallet[]>(license, 'wallets')
      const total = quote.lines.reduce((sum, line) => sum + line.amount, 0)
      if (total > (wallets.find((wallet) => wallet.unit === 'cny_micros')?.available ?? 0)) {
        throw new Error('AI 余额不足')
      }
      active.signal.throwIfAborted()
      const timer = setTimeout(() => {
        if (preparedBatch?.quote.id === quote.id) void discardQuote(preparedBatch)
      }, Math.max(0, Date.parse(quote.expiresAt) - Date.now())).unref()
      preparedBatch = { license, quote, drafts, timer }
      return quote
    } catch (error) {
      await Promise.allSettled(drafts.map(({ task }) => cancelIncompleteTask(license, task.task_id)))
      throw error
    } finally {
      activeRuns.delete(current)
      quoting = false
    }
  })

  handle('controller/production/startQuotedDraft', (input) => {
    const batch = preparedBatch
    if (!batch || batch.quote.id !== input?.id) throw new Error('报价已失效，请重新获取报价')
    return start('draft', async (prefs) => {
      const root = await realpath(prefs.draftDir)
      const probe = await mkdtemp(path.join(root, '.workbench-access-'))
      await rm(probe, { force: true, recursive: true })
      for (const { episodes } of batch.drafts) {
        await checkSpace(root, mediaSize(episodes.map(({ source }) => source)))
        for (const { source } of episodes) {
          const current = await lstat(source.file).catch(() => undefined)
          if (!current?.isFile() || current.size !== source.bytes || current.mtimeMs !== source.mtimeMs || current.ino !== source.ino) {
            throw new Error(`${source.name} 已移动或发生变化，请重新扫描和报价`)
          }
        }
      }
      return { candidates: batch.drafts.map(({ candidate }) => candidate) }
    }, batch)
  })

  handle('controller/production/discardDraftQuote', async (input): Promise<true> => {
    if (preparedBatch && preparedBatch.quote.id === input?.id && preparedBatch.license === licensing.currentLicenseID()) await discardQuote(preparedBatch)
    return true
  })

  handle('controller/production/list', () => {
    const license = licensing.currentLicenseID()
    interruptUnownedTranscode(license)
    const runs = listRuns(license)
    if (license) {
      const live = new Set<string>()
      for (const run of activeRuns) if (run.runID && run.license === license) live.add(run.runID)
      for (const run of runs.filter(({ state }) => busy(state))) {
        if (live.has(run.id)) continue
        interruptRun(run, '上次运行中断，可重新提交所需分集')
        saveRun(run, license)
      }
    }
    // The renderer opens artifacts by their task and episode IDs.
    return runs.map((run) => ({ ...run, dramas: run.dramas.map((drama) => ({ ...drama, episodes: drama.episodes.map((episode) => ({
      ...episode, output: episode.output ? path.basename(episode.output) : undefined,
    })) })) }))
  })

  handle('controller/production/openOutput', async (input): Promise<true> => {
    const run = listRuns(licensing.currentLicenseID()).find(({ id }) => id === input?.id)
    const episode = run?.dramas.find(({ id }) => id === input?.dramaId)?.episodes.find(({ name }) => name === input?.episode)
    if (!episode?.output || episode.state !== 'succeeded') throw new Error('该分集暂无可用的成果')
    const item = await lstat(episode.output).catch(() => undefined)
    if (!item || (run?.kind === 'draft' ? !item.isDirectory() : !item.isFile())) throw new Error('成果已移动或删除')
    const result = await shell.openPath(item.isDirectory() ? episode.output : path.dirname(episode.output))
    if (result) throw new Error('无法打开成果目录')
    return true
  })
  app.on('before-quit', onClose)
  window.once('closed', () => {
    onClose()
    app.removeListener('before-quit', onClose)
    channels.forEach((channel) => ipcMain.removeHandler(channel))
  })
}
