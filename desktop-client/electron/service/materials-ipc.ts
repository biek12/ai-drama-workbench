import { createHash, randomInt, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { dialog, ipcMain, shell } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { imageEffectTemplates, materialLabels, type MaterialContext, type MaterialOperations, type MaterialRequest, type MaterialRun,
  type StoryboardEpisode, type StoryboardProject, type StoryboardShot, type StoryboardStill } from '../../shared/materials'
import type { OutputEpisodeSelection } from '../../shared/production'
import type { IPCResult } from '../../shared/settings'
import { composeVisualPrompt } from '../../shared/style-presets'
import { CloudError } from './cloud'
import { licensing } from './license-session'
import { getLibraryDrama } from './drama-library-store'
import { database, getPreferences, getReportProfile } from './settings-store'
import { locateDraftInputs, remakeTitleSource, resolveOutputEpisode } from './media-ipc'
import {
  findPosterReference, findSynopsis, frameAt, mediaDuration, normalizeImage, readMaterialFile, storyboardFrames,
} from './material-media'
import { costFiles, storyboardFiles, type MaterialFile, type ShotAnalysis } from './material-render'
import { controlStoryboardWorkflow, exportDramaAnalysis, exportPipelineVideo, exportWhiteModel, listStoryboardWorkflows, readStoryboardWorkflow, reviewWhiteModel, saveAdaptationReview, savePhysicalCuts, startStoryboardWorkflow } from './storyboard-workflow'
import { installWhiteModelBlender, whiteModelStatus } from './white-model-runtime'
import { listPipelineTitles, readPipelineProject, savePipelineProject } from './script-pipeline'
import { sourceEpisodeFormats } from './source-episode-formats'
import { createMaterialQuote, discardMaterialQuote, readMaterialJob, readStoryboardPrice, submitMaterialQuote, type MaterialAsset, type MaterialQuote } from './material-cloud'
import {
  analyzeOriginalNovel, listOverviewVersions, parseSynopsis, readNovel, readOverviewPoster,
  readOverviewSynopsis, saveNovel, saveOverviewVersion, type OverviewSource,
} from './material-overview'

interface StoredRun {
  run: MaterialRun
  outputId?: string
  title: string
  source: string
  license?: string
  storyboardLayout?: number
  storyboardEpisodes?: { episode: string; number: number; state: StoryboardEpisode['state'] }[]
  steps?: CloudStep[]
}

interface StoredStill { at: number; data: string }

interface CloudStep {
  id: string
  quote: MaterialQuote
  jobId?: string
  state?: 'succeeded' | 'failed'
  settledAmount?: number
  number?: number
  episode?: string
  frames?: (StoredStill & { begin?: number; end?: number; grid?: StoredStill[] })[]
}

const storyboardLayout = 2
const operating = new Set<string>()
const isDramaId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)
const message = (error: unknown) => error instanceof Error ? error.message : '补图失败，请重试'

function persist(record: StoredRun): MaterialRun {
  const { id, dramaId, createdAt } = record.run
  database().prepare(`INSERT INTO material_run (id, drama_id, created_at, state_json) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json`).run(id, dramaId, createdAt, JSON.stringify(record))
  return record.run
}

function findRun(id: string): StoredRun {
  const row = database().prepare('SELECT state_json FROM material_run WHERE id = ?').get(typeof id === 'string' ? id : '')
  if (typeof row?.state_json !== 'string') throw new Error('找不到这次补图记录')
  return JSON.parse(row.state_json) as StoredRun
}

function listRuns(dramaId: string, scope?: 'storyboard'): MaterialRun[] {
  if (!isDramaId(dramaId)) throw new Error('剧目标识无效')
  return database().prepare(`
    SELECT json_extract(state_json, '$.run') AS run_json FROM material_run WHERE drama_id = ?
      AND CASE WHEN ? THEN json_extract(state_json, '$.run.kind') IN ('storyboard', 'shot_video')
        ELSE json_extract(state_json, '$.run.kind') != 'shot_video' END
    ORDER BY (json_extract(state_json, '$.run.state') = 'working') DESC, created_at DESC LIMIT ?
  `)
    .all(dramaId, scope === 'storyboard' ? 1 : 0, scope === 'storyboard' ? -1 : 30).map((row) => JSON.parse(String(row.run_json)) as MaterialRun)
}

/** 成片目录的标识与草稿输入保持一致，便于转码后直接接续材料生成。 */
export function materialOutputId(directory: string): string {
  return createHash('sha256').update(directory).digest('hex')
}

/** 等待一次材料生成结束；转码流程用它把勾选的材料串在同一任务中。 */
export async function waitMaterialRun(id: string, signal?: AbortSignal, onUpdate?: (run: MaterialRun) => void): Promise<MaterialRun> {
  for (;;) {
    signal?.throwIfAborted()
    const current = await checkRun(id)
    onUpdate?.(current)
    if (current.state !== 'working') return current
    await delay(4000, undefined, { signal })
  }
}

export const startMaterialRun = (input: MaterialRequest) => start(input)
export const checkMaterialRun = (id: string) => checkRun(id)

async function dramaSource(id: string) {
  const entry = isDramaId(id) ? getLibraryDrama(id) : null
  if (!entry) throw new Error('找不到剧目，请重新扫描素材')
  const sourcePath = path.join(entry.directory, entry.drama.name)
  const root = await realpath(entry.directory).catch(() => undefined)
  const canonicalSource = await realpath(sourcePath).catch(() => undefined)
  const source = root && canonicalSource && path.dirname(canonicalSource) === root ? canonicalSource : undefined
  const title = entry.drama.outputTitle.trim() || entry.drama.name
  return { entry, title, source }
}

async function dramaInputs(id: string) {
  const details = await dramaSource(id)
  const outputRoot = getPreferences().values.outputDir
  const [outputs, directory] = await Promise.all([
    locateDraftInputs(details.entry.directory, outputRoot, new Set([details.title, details.entry.drama.name]), id),
    outputRoot ? realpath(outputRoot).catch(() => undefined) : undefined,
  ])
  const standaloneOutput = directory && (await lstat(directory).catch(() => undefined))?.isDirectory()
    ? { id: materialOutputId(directory), name: '制作材料', directory, episodes: [] }
    : undefined
  return { ...details, outputs, standaloneOutput }
}

async function qualificationFiles(source?: string): Promise<string[]> {
  if (!source) return []
  const entries = await readdir(source, { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isFile() &&
    /资质|许可证|备案|营业执照|版权|授权|权属/.test(entry.name) &&
    /\.(pdf|docx?|png|jpe?g|webp|txt)$/i.test(entry.name)).map(({ name }) => name)
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
}

async function overviewSource(id: string): Promise<OverviewSource> {
  const { entry, source, outputs } = await dramaInputs(id)
  return { id, name: entry.drama.name, outputTitle: entry.drama.outputTitle, source, output: outputs.at(-1)?.directory }
}

async function inspect(id: string): Promise<MaterialContext> {
  const { entry, source, title, outputs, standaloneOutput } = await dramaInputs(id)
  const synopsis = await readOverviewSynopsis({ id, name: entry.drama.name, outputTitle: entry.drama.outputTitle, source })
  return {
    dramaId: id, title, standaloneOutput, novel: readNovel(id),
    synopsis: synopsis ?? undefined, qualifications: await qualificationFiles(source),
    outputs: outputs.map((item) => ({
      id: item.id, name: item.name, directory: item.directory, episodes: item.episodes.map(({ name }) => name),
    })),
  }
}

function novelContext(id: string, text?: string) {
  const novel = readNovel(id)
  if (!novel) return text ?? ''
  const reference = '已确认的原著：' + novel.title + (novel.author ? '，作者：' + novel.author : '')
  return [reference, novel.notes && '已确认的原著剧情资料：' + novel.notes, text].filter(Boolean).join('\n\n')
}


interface StoryboardRecord {
  run: MaterialRun
  outputId: string
  episodes?: StoredRun['storyboardEpisodes']
}

function storyboardRecords(dramaId: string): StoryboardRecord[] {
  if (!isDramaId(dramaId)) throw new Error('剧目标识无效')
  return database().prepare(`
    SELECT json_extract(state_json, '$.run') AS summary, json_extract(state_json, '$.outputId') AS output_id,
      json_extract(state_json, '$.storyboardEpisodes') AS episodes
    FROM material_run WHERE drama_id = ? AND json_extract(state_json, '$.run.kind') = 'storyboard'
      AND json_extract(state_json, '$.outputId') IS NOT NULL ORDER BY created_at DESC, rowid DESC
  `).all(dramaId).map((row) => ({
    run: JSON.parse(String(row.summary)) as MaterialRun, outputId: String(row.output_id),
    episodes: typeof row.episodes === 'string' ? JSON.parse(row.episodes) as StoredRun['storyboardEpisodes'] : undefined,
  }))
}

function storyDetailsName(number: number): string { return `第${number}集分镜明细.json` }

type StoredShot = Omit<StoryboardShot, 'grid' | 'image'> & { gridSeconds?: number[] }

async function readStoryDetails(directory: string, name: string): Promise<{ episode: string; frames: StoredShot[] } | undefined> {
  if (!/^第\d+集分镜明细\.json$/.test(name)) return
  try {
    const value = JSON.parse((await readMaterialFile(path.join(directory, name), 65536)).toString('utf8'))
    if (typeof value?.episode === 'string' && Array.isArray(value.frames) && value.frames.length <= 12) return value
  } catch { /* Results may have been moved. */ }
}

async function storyboardEntries(dramaId: string) {
  const records = storyboardRecords(dramaId)
  return (await Promise.all(records.map(async ({ run, outputId, episodes }) => {
    if (episodes) return episodes.map(({ episode, number, state }) => ({
      episode, outputId, runId: run.id, state, directory: run.directory, file: storyDetailsName(number),
    }))
    if (!run.directory || !run.files) return []
    const directory = run.directory
    return (await Promise.all(run.files.map(async (file) => {
      const details = await readStoryDetails(directory, file)
      return details && { episode: details.episode, outputId, runId: run.id, state: 'done' as const, directory, file }
    }))).filter((entry) => entry !== undefined)
  }))).flat()
}

async function storyboardProgress(dramaId: string): Promise<StoryboardEpisode[]> {
  const latest = new Map<string, StoryboardEpisode>()
  for (const { outputId, episode, runId, state, directory, file } of await storyboardEntries(dramaId)) {
    if (state === 'done' && (!directory || !(await lstat(path.join(directory, file)).catch(() => undefined))?.isFile())) continue
    const key = JSON.stringify([outputId, episode])
    if (!latest.has(key)) latest.set(key, { outputId, episode, runId, state })
  }
  const videos = database().prepare(`
    SELECT json_extract(state_json, '$.run.shot.outputId') AS output_id,
      json_extract(state_json, '$.run.shot.episode') AS episode,
      MAX(json_extract(state_json, '$.run.state') = 'done') AS completed,
      MAX(json_extract(state_json, '$.run.state') = 'working') AS working
    FROM material_run WHERE drama_id = ? AND json_extract(state_json, '$.run.kind') = 'shot_video'
    GROUP BY output_id, episode, json_extract(state_json, '$.run.shot.index')
  `).all(dramaId)
  for (const { output_id, episode, completed, working } of videos) {
    const item = latest.get(JSON.stringify([output_id, episode]))
    if (!item) continue
    item.videos ??= { completed: 0, working: 0, failed: 0 }
    if (completed) item.videos.completed++
    if (working) item.videos.working++
    if (!completed && !working) item.videos.failed++
  }
  return [...latest.values()]
}

async function findStoryDetails(input: OutputEpisodeSelection) {
  for (const entry of await storyboardEntries(input.dramaId)) {
    if (entry.outputId !== input.outputId || entry.episode !== input.episode || entry.state !== 'done' || !entry.directory) continue
    const details = await readStoryDetails(entry.directory, entry.file)
    if (details?.episode === input.episode) return details
  }
}

async function readStoryboard(input: OutputEpisodeSelection): Promise<StoryboardShot[]> {
  const [file, details] = await Promise.all([resolveOutputEpisode(input), findStoryDetails(input)])
  if (!details) return []
  const validTime = (at: unknown): at is number => typeof at === 'number' && Number.isFinite(at) && at >= 0 && at <= 86400
  async function still(atSeconds: number, bound: number): Promise<StoryboardStill> {
    const image = await frameAt(file, atSeconds, bound).catch(() => undefined)
    return { atSeconds, image: image && `data:image/png;base64,${image.toString('base64')}` }
  }
  const shots: StoryboardShot[] = []
  for (const shot of details.frames) {
    if (!validTime(shot?.atSeconds) || typeof shot.description !== 'string') continue
    const main = await still(shot.atSeconds, 720)
    const grid = await Promise.all((Array.isArray(shot.gridSeconds) ? shot.gridSeconds.slice(0, 4) : [])
      .filter(validTime).map((at) => still(at, 280)))
    shots.push({
      ...main, grid, description: shot.description,
      scene: typeof shot.scene === 'string' ? shot.scene : undefined,
      roles: typeof shot.roles === 'string' ? shot.roles : undefined,
      prompt: typeof shot.prompt === 'string' ? shot.prompt : undefined,
      beginSeconds: validTime(shot.beginSeconds) ? shot.beginSeconds : undefined,
      endSeconds: validTime(shot.endSeconds) ? shot.endSeconds : undefined,
    })
  }
  return shots
}

function getStoryboardProject(dramaId: string): StoryboardProject {
  if (!isDramaId(dramaId) || !getLibraryDrama(dramaId)) throw new Error('找不到这部剧')
  const row = database().prepare('SELECT revision, value FROM storyboard_project WHERE drama_id = ?').get(dramaId)
  if (!row) return { revision: 0, script: '', characters: [], shots: {} }
  return { ...JSON.parse(String(row.value)), revision: Number(row.revision) } as StoryboardProject
}

function saveStoryboardProject(dramaId: string, project: StoryboardProject): StoryboardProject {
  const current = getStoryboardProject(dramaId)
  if (current.revision !== project?.revision) throw new Error('工作台资料已更新，请重新进入后再编辑')
  const text = (value: unknown, limit: number) => typeof value === 'string' && value.length <= limit
  const strings = (value: unknown, limit: number) => Array.isArray(value) && value.length <= 50 && value.every((item) => text(item, limit))
  if (!text(project.script, 50000) || !Array.isArray(project.characters) || project.characters.length > 100 ||
    (project.scripts !== undefined && (!project.scripts || typeof project.scripts !== 'object' || Array.isArray(project.scripts) ||
      Object.values(project.scripts).some((script) => !text(script, 50000)))) ||
    project.characters.some((character) => !character || !text(character.id, 60) || !text(character.name, 100) ||
      !character.name.trim() || !text(character.appearance, 2000) || !text(character.wardrobe, 2000)) ||
    !project.shots || typeof project.shots !== 'object' || Array.isArray(project.shots) ||
    Object.values(project.shots).some((shot) => !shot || !text(shot.description, 4000) || !text(shot.prompt, 4000) ||
      !text(shot.dialogue, 2000) || !text(shot.sound, 2000) || !strings(shot.characters, 60) || !strings(shot.checks, 60) ||
      (shot.selectedVideoId !== undefined && !text(shot.selectedVideoId, 60)))) {
    throw new Error('工作台资料格式无效或超过长度限制')
  }
  const { script, scripts, characters, shots } = project
  const value = JSON.stringify({ script, scripts, characters, shots })
  if (value.length > 4_000_000) throw new Error('工作台资料超出存储限制')
  const revision = current.revision + 1
  database().prepare(`INSERT INTO storyboard_project (drama_id, revision, value) VALUES (?, ?, ?)
    ON CONFLICT(drama_id) DO UPDATE SET revision = excluded.revision, value = excluded.value`).run(dramaId, revision, value)
  return { revision, script, scripts, characters, shots }
}

async function outputFor(id: string, outputId: string | undefined, standalone: boolean) {
  const inputs = await dramaInputs(id)
  const configured = inputs.standaloneOutput
  const output = inputs.outputs.find(({ id }) => id === outputId) ??
    (standalone && configured?.id === outputId ? configured : undefined)
  if (!output) throw new Error('选择的成片目录已变化，请重新读取')
  return { ...inputs, output }
}

function synopsisFiles(title: string, synopsis: string): MaterialFile[] {
  return [
    { name: '剧名.txt', bytes: Buffer.from(title + '\n') },
    { name: '简介.txt', bytes: Buffer.from(synopsis + '\n') },
  ]
}

function parseTitleChoices(bytes: Buffer): string[] {
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  const titles = value && typeof value === 'object' && 'titles' in value ? value.titles : undefined
  if (!Array.isArray(titles) || !titles.length || titles.length > 3 ||
      !titles.every((title): title is string => typeof title === 'string' && !!title.trim() && [...title].length <= 120)) {
    throw new Error('云端剧名候选无效')
  }
  return [...new Set(titles.map((title) => title.trim()))]
}

function parseStoryboard(bytes: Buffer, count: number): ShotAnalysis[] {
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as { shots?: unknown[] } | null
  const shots = value?.shots
  if (!Array.isArray(shots) || count === 0 || shots.length !== count) {
    throw new Error('视觉分析结果与所选分镜不一致')
  }
  const text = (entry: unknown, limit: number) => typeof entry === 'string' ? entry.trim().slice(0, limit) || undefined : undefined
  return shots.map((entry) => {
    const shot = entry && typeof entry === 'object' ? entry as Partial<Record<keyof ShotAnalysis, unknown>> : {}
    const description = text(shot.description, 1200)
    if (!description) throw new Error('视觉分析结果缺少画面描述')
    return { description, scene: text(shot.scene, 300), roles: text(shot.roles, 300), prompt: text(shot.prompt, 600) }
  })
}

async function publish(record: StoredRun, output: string, files: MaterialFile[], partial = false): Promise<MaterialRun> {
  if (record.run.kind === 'title') throw new Error('剧名候选保存在工作台')
  const outputReal = await realpath(output)
  const outputRoot = await realpath(getPreferences().values.outputDir).catch(() => undefined)
  // 新产物统一归入「输出目录/制作材料/剧名」；旧版仍写回成片目录内的「制作材料」。
  const base = outputRoot && (outputReal === outputRoot || outputReal.startsWith(outputRoot + path.sep))
    ? path.join(outputRoot, '制作材料', safeFileTitle(record.title))
    : path.join(outputReal, '制作材料')
  await mkdir(base, { recursive: true })
  if (!(await lstat(base)).isDirectory() || await realpath(base) !== base) throw new Error('制作材料目录指向其他位置')
  const label = record.run.kind === 'shot_video' ? '镜头视频' : materialLabels[record.run.kind]
  const directory = path.join(base, label + '-' + record.run.id)
  const manifest = {
    ...record.run, state: partial ? 'partial' as const : 'done' as const, directory, files: [...files.map(({ name }) => name), '材料来源.json'],
  }
  const existing = await lstat(directory).catch(() => undefined)
  if (existing && !existing.isDirectory()) throw new Error('材料输出目录已被占用')
  if (!existing) {
    const stage = await mkdtemp(path.join(base, '.writing-'))
    try {
      for (const file of files) await writeFile(path.join(stage, file.name), file.bytes, { flag: 'wx' })
      await writeFile(path.join(stage, '材料来源.json'), JSON.stringify({
        id: record.run.id, dramaId: record.run.dramaId, kind: record.run.kind, title: record.title,
        mode: record.run.mode, source: record.source, jobs: record.steps?.map(({ episode, jobId, state }) => ({ episode, jobId, state })),
        date: record.run.createdAt, shot: record.run.shot,
      }, null, 2), { flag: 'wx' })
      await rename(stage, directory)
    } catch (error) {
      if (path.dirname(stage) === base && path.basename(stage).startsWith('.writing-')) {
        await rm(stage, { recursive: true, force: true }).catch(() => undefined)
      }
      throw error
    }
  } else {
    const written = JSON.parse((await readMaterialFile(path.join(directory, '材料来源.json'), 65536)).toString('utf8')) as { id?: string }
    if (written.id !== record.run.id) throw new Error('材料输出目录已被其他版本占用')
  }
  const note = partial ? '部分分集未生成，可再次补齐' : record.run.kind === 'cost' ? record.run.message : undefined
  return persist({ ...record, run: { ...manifest, message: note }, steps: undefined })
}

function safeFileTitle(title: string): string {
  const safe = title.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').replace(/[. ]+$/g, '').slice(0, 85)
  return safe || '短剧'
}

function storyName(title: string, number: number): string {
  return `${safeFileTitle(title)}-第${number}集过程图.jpg`
}

async function alreadyCreated(dramaId: string, directory: string, title: string, filename: string): Promise<boolean> {
  if ((await lstat(path.join(directory, filename)).catch(() => undefined))?.isFile()) return true
  const roots = [
    path.join(getPreferences().values.outputDir, '制作材料', safeFileTitle(title)),
    path.join(directory, '制作材料'),
  ]
  const rows = database().prepare(`
    SELECT state_json FROM material_run WHERE drama_id = ? AND json_extract(state_json, '$.storyboardLayout') = ?
      AND json_extract(state_json, '$.outputId') = ?
      AND json_extract(state_json, '$.run.state') IN ('done', 'partial') ORDER BY created_at DESC
  `).all(dramaId, storyboardLayout, materialOutputId(directory))
  for (const row of rows) {
    const { run } = JSON.parse(String(row.state_json)) as StoredRun
    if (run.directory && roots.includes(path.dirname(run.directory)) && run.files?.includes(filename) &&
      (await lstat(path.join(run.directory, filename)).catch(() => undefined))?.isFile()) return true
  }
  return false
}

async function start(input: MaterialRequest, importTitle?: string): Promise<MaterialRun> {
  if (!isDramaId(input?.dramaId) || (input.kind !== 'title' && !Object.hasOwn(materialLabels, input.kind))) throw new Error('剧目或材料类型无效')
  if (input.episode !== undefined && (input.kind !== 'storyboard' || typeof input.episode !== 'string' || !input.episode)) {
    throw new Error('请选择要分析的成片分集')
  }
  if (input.kind === 'image_effects' && (!input.effectTemplate || !Object.hasOwn(imageEffectTemplates, input.effectTemplate))) {
    throw new Error('请选择图像特效模板')
  }
  if (input.kind === 'poster' && input.posterMode !== undefined && !['auto', 'text', 'image'].includes(input.posterMode)) {
    throw new Error('请选择有效的海报生成方式')
  }
  const lock = input.dramaId
  if (operating.has(lock)) throw new Error('这部剧已有补图操作，请等待完成')
  const runs = listRuns(lock)
  if (importTitle) {
    const existing = runs.find((item) => item.kind === 'title' && item.state === 'done' && findRun(item.id).title === importTitle)
    if (existing) return existing
  }
  const pending = runs.find((item) => item.kind === input.kind && item.state === 'working')
  if (pending) {
    if (input.kind === 'title') {
      if (importTitle && findRun(pending.id).title !== importTitle) throw new Error('上一批剧名仍在生成，请稍后再试')
      return pending
    }
    throw new Error('该材料已有正在处理的记录')
  }
  operating.add(lock)
  const record: StoredRun = {
    run: { id: randomUUID(), dramaId: input.dramaId, kind: input.kind, mode: input.kind === 'cost' ? 'local' : 'ai',
      state: 'working', createdAt: new Date().toISOString() },
    outputId: input.outputId, title: '', source: '',
    license: importTitle ? licensing.currentLicenseID() : undefined,
    steps: [],
  }
  const steps = record.steps ?? []
  try {
    if (input.kind === 'title') {
      const assets: MaterialAsset[] = []
      record.title = importTitle ?? ''
      record.source = '原剧名'
      if (!importTitle) {
        const { entry, source } = await dramaSource(input.dramaId)
        record.title = [...entry.drama.name].slice(0, 120).join('')
        const synopsis = await readOverviewSynopsis({ id: input.dramaId, name: entry.drama.name, outputTitle: entry.drama.outputTitle, source })
        const text = novelContext(input.dramaId, synopsis?.text)
        if (text) assets.push({ bytes: Buffer.from(text), purpose: 'source_text', mime: 'text/plain' })
        record.source = [synopsis?.source, readNovel(input.dramaId) && '已确认原著'].filter(Boolean).join('、') || record.source
      }
      const quote = await createMaterialQuote('title', record.title, 1, assets, { original_title: record.title })
      steps.push({ id: randomUUID(), quote })
      record.run.amount = quote.amount
      record.run.billingUnit = 'cny_micros'
      persist(record)
      return await checkRun(record.run.id)
    }
    const standalone = input.kind === 'synopsis' || input.kind === 'poster' && input.posterMode !== 'image'
    const { entry, title, source, output } = await outputFor(input.dramaId, input.outputId, standalone)
    record.title = title
    const episode = output.episodes[0]
    const video = episode && path.join(output.directory, episode.name)

    if (input.kind === 'cost') {
      const profile = getReportProfile()
      let seconds = 0
      for (const item of output.episodes) seconds += await mediaDuration(path.join(output.directory, item.name))
      const amount = String(randomInt(1, 11))
      const missing = [!profile.subject && '报审机构', !profile.seal && '印章', !profile.signature && '签名'].filter(Boolean)
      record.run.message = missing.length ? `成本报表设置中缺少${missing.join('、')}，报告对应位置待补齐` : '已使用成本报表设置中的印章和签名'
      record.source = '成片实测时长、自动估算金额及成本报表设置。' + record.run.message
      const files = await costFiles(title, profile, output.episodes.length, seconds, amount)
      return await publish(record, output.directory, files.map((file) => ({ ...file, name: safeFileTitle(title) + '-' + file.name })))
    }
    const original = source && (input.kind === 'synopsis' || input.kind === 'poster') ? await findSynopsis(source, entry.drama.name) : null
    const selected = input.kind === 'poster' || input.kind === 'synopsis'
      ? await readOverviewSynopsis({ id: input.dramaId, name: entry.drama.name, outputTitle: entry.drama.outputTitle, source }) : null
    const sourceText = input.kind === 'poster' ? selected ?? original : original ?? selected
    const synopsis = sourceText?.text ?? ''
    if (input.kind === 'synopsis') {
      const novel = readNovel(input.dramaId)
      if (!sourceText && !novel?.notes) throw new Error('请在素材目录添加简介.txt，或在原小说资料中填写已核对的剧情参考')
      record.source = [sourceText?.source, novel && '已确认原著'].filter(Boolean).join('、')
      const quote = await createMaterialQuote('synopsis', title, 1, [{
        bytes: Buffer.from(novelContext(input.dramaId, synopsis)), purpose: 'source_text', mime: 'text/plain',
      }], { drama_name: [...title].slice(0, 120).join(''), old_name: [...entry.drama.name].slice(0, 120).join(''),
        instruction: '从提供的剧情改写约 100 字以内的简介。返回 UTF-8 文本或 JSON intro。' })
      steps.push({ id: randomUUID(), quote })
    } else if (input.kind === 'poster' || input.kind === 'image_effects') {
      const needsReference = input.kind === 'image_effects' || input.posterMode === 'image'
      const usesReference = input.kind === 'image_effects' || input.posterMode !== 'text'
      const reference = usesReference && (source || episode)
        ? await findPosterReference(source ?? output.directory, episode ? output.directory : undefined)
        : undefined
      const posterImage = reference ? await readMaterialFile(reference, 10 * 1024 * 1024)
        .then((file) => normalizeImage(file, 1100)).catch(() => undefined) : undefined
      let image = posterImage
      if (usesReference && !image && video) {
        image = await mediaDuration(video).then((duration) => frameAt(video, duration * 0.35)).catch(() => undefined)
      }
      if (needsReference && !image) throw new Error('未找到参考海报，也无法从成片提取参考图')
      record.source = reference && posterImage ? path.basename(reference) : image ? '成片截帧 · ' + episode?.name : sourceText?.source ?? '剧名文生图'
      const assets: MaterialAsset[] = image ? [{ bytes: image, purpose: 'reference_image', mime: 'image/png' }] : []
      const quote = await createMaterialQuote(input.kind, title, 1, assets, input.kind === 'image_effects' ? {
        template_id: input.effectTemplate,
      } : {
        title: [...title].slice(0, 120).join(''), synopsis, aspect_ratio: '2:3',
        instruction: '制作竖版短剧海报，准确展示剧名。如有参考图，保留可识别的人物和作品主题。',
      })
      steps.push({ id: randomUUID(), quote })
    } else {
      record.source = input.episode ? '指定成片分集的场景切分、主画面与四宫格' : '前 4 集可用成片的场景切分、每集两个镜头的主画面与四宫格'
      record.storyboardLayout = storyboardLayout
      const episodes = input.episode ? output.episodes.filter(({ name }) => name === input.episode) : output.episodes.slice(0, 4)
      if (!episodes.length) throw new Error('没有可分析的成片分集')
      record.storyboardEpisodes = []
      const numbers = new Set<number>()
      for (const [index, item] of output.episodes.entries()) {
        const parsed = Number(item.name.match(/第\s*(\d+)\s*集/)?.[1])
        let number = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : index + 1
        while (numbers.has(number)) number++
        numbers.add(number)
        if (!episodes.includes(item)) continue
        const existing = input.episode
          ? await findStoryDetails({ dramaId: input.dramaId, outputId: output.id, episode: item.name })
          : await alreadyCreated(input.dramaId, output.directory, title, storyName(title, number))
        if (existing) continue
        record.storyboardEpisodes.push({ episode: item.name, number, state: 'working' })
        const file = path.join(output.directory, item.name)
        const duration = await mediaDuration(file)
        const frames = await storyboardFrames(file, duration)
        const quote = await createMaterialQuote('storyboard', title, duration, frames.map(({ png }) => ({
          bytes: png, purpose: 'storyboard_frame', mime: 'image/png',
        })), { title, episode: item.name, timestamps: frames.map(({ at }) => at),
          instruction: '按素材顺序返回 JSON 对象，shots 数组与图片逐一对应。每项包含 description（可见画面描述），可附 scene（场景）、roles（画面可见人物）、prompt（根据实拍画面给出的镜头提示词）。所有字段均为简体中文字符串。不要推测人物姓名、台词或原著。' })
        steps.push({
          id: randomUUID(), quote, number, episode: item.name,
          frames: frames.map(({ at, png, begin, end, grid }) => ({
            at, data: png.toString('base64'), begin, end, grid: grid?.map((still) => ({ at: still.at, data: still.png.toString('base64') })),
          })),
        })
      }
      if (!steps.length) {
        const note = input.episode ? '该集已有过程图' : '前 ' + episodes.length + ' 集已有过程图'
        return persist({ ...record, run: { ...record.run, state: 'done', message: note, directory: output.directory }, steps: undefined })
      }
    }
    record.run.amount = steps.reduce((amount, step) => amount + step.quote.amount, 0)
    record.run.billingUnit = 'cny_micros'
    persist(record)
    return await checkRun(record.run.id)
  } catch (error) {
    if (importTitle && steps.length) return persist(record)
    for (const step of steps) await discardMaterialQuote(step.quote, step.id).catch(() => undefined)
    for (const episode of record.storyboardEpisodes ?? []) episode.state = 'failed'
    return persist({ ...record, run: { ...record.run, state: 'failed', message: message(error) }, steps: undefined })
  } finally {
    operating.delete(lock)
  }
}

async function checkRun(id: string): Promise<MaterialRun> {
  const record = findRun(id)
  if (record.license && record.license !== licensing.currentLicenseID()) throw new Error('激活账号已切换，请切回原账号查看生成结果')
  if (!record.steps?.length || record.run.state !== 'working' || operating.has(id)) return record.run
  operating.add(id)
  try {
    for (const step of record.steps) {
      if (step.state) continue
      try {
        if (!step.jobId) {
          step.jobId = await submitMaterialQuote(step.quote, step.id)
          persist(record)
        }
        const result = await readMaterialJob(step.jobId, false)
        if (result.state === 'succeeded') {
          step.state = 'succeeded'
          step.settledAmount = result.settledAmount
        }
        if (result.state === 'reconciling') {
          step.state = 'failed'
          record.run.message = '云端结果待核实，本步已失败，可重新生成'
        }
        if (result.state === 'failed' || result.state === 'canceled') {
          step.state = 'failed'
          if (result.diagnostic === 'visual_request_rejected') record.run.message = '火山智能绘图拒绝请求，请核对服务权限、提示词或参考图'
          if (result.diagnostic === 'visual_permission_denied') record.run.message = '当前火山 API Key 无权调用智能绘图，请核对视觉智能（cv）授权和所选模型的开通状态'
          if (result.diagnostic === 'visual_rate_limit') record.run.message = '火山智能绘图调用受限，请稍后重试'
          if (result.diagnostic === 'ark_request_rejected') record.run.message = '火山方舟拒绝请求，请核对推理权限和 Lite 模型开通状态'
          if (result.diagnostic === 'ark_model_not_open') record.run.message = '当前火山方舟账号未开通该模型，请在方舟控制台开通后重试'
          if (result.diagnostic === 'ark_rate_limit') record.run.message = '火山方舟调用受限，请稍后重试'
          if (result.diagnostic === 'ark_invalid_source') record.run.message = '剧情素材无效，请检查源剧情文本'
          if (result.diagnostic === 'ark_invalid_output') record.run.message = '火山方舟未返回有效文本，请重试'
        }
      } catch (error) {
        if (!step.jobId && error instanceof CloudError &&
          ['QUOTE_CHANGED', 'QUOTE_EXPIRED', 'PROVIDER_CHANGED', 'PROVIDER_UNAVAILABLE', 'AI_BUDGET_UNAVAILABLE', 'INSUFFICIENT_QUOTA'].includes(error.code)) {
          step.state = 'failed'
          record.run.message = message(error)
        } else throw error
      }
    }
    if (record.steps.some(({ state }) => !state)) {
      record.run.message ||= '等待云端生成'
      return persist(record)
    }
    const succeeded = record.steps.filter(({ state }) => state === 'succeeded')
    if (succeeded.every(step => step.settledAmount != null)) {
      record.run.settledAmount = succeeded.reduce((total, step) => total + (step.settledAmount ?? 0), 0)
    }
    if (!succeeded.length) {
      const failure = record.run.message === '等待云端生成' ? undefined : record.run.message
      for (const episode of record.storyboardEpisodes ?? []) episode.state = 'failed'
      return persist({ ...record, steps: undefined, run: { ...record.run, state: 'failed', message: failure || '云端生成失败' } })
    }
    persist(record)
    if (record.run.kind === 'title') {
      const step = succeeded[0]
      if (!step?.jobId) throw new Error('云端任务缺少作业编号')
      const { artifact } = await readMaterialJob(step.jobId)
      if (!artifact) throw new Error('云端生成结果尚不可读取')
      return persist({ ...record, steps: undefined,
        run: { ...record.run, state: 'done', message: undefined, titles: parseTitleChoices(artifact) } })
    }
    const standalone = record.run.kind === 'synopsis' || record.run.kind === 'poster'
    const { output } = await outputFor(record.run.dramaId, record.outputId, standalone)
    const files: MaterialFile[] = []
    for (const step of succeeded) {
      if (!step.jobId) throw new Error('云端任务缺少作业编号')
      const { artifact } = await readMaterialJob(step.jobId, true, record.run.kind === 'shot_video' ? 64 * 1024 * 1024 : undefined)
      if (!artifact) throw new Error('云端生成结果尚不可读取')
      if (record.run.kind === 'shot_video') {
        if (artifact.length < 12 || artifact.toString('ascii', 4, 8) !== 'ftyp') throw new Error('云端没有返回可播放的 MP4 视频')
        files.push({ name: '镜头视频.mp4', bytes: artifact })
      } else if (record.run.kind === 'synopsis') files.push(...synopsisFiles(record.title, parseSynopsis(artifact)))
      else if (record.run.kind === 'poster' || record.run.kind === 'image_effects') {
        files.push({ name: safeFileTitle(record.title) + '-' + materialLabels[record.run.kind] + '.png', bytes: normalizeImage(artifact, 2048) })
      } else {
        const decode = ({ at, data }: StoredStill) => ({ at, png: Buffer.from(data, 'base64') })
        const frames = (step.frames ?? []).map((frame) => ({
          ...decode(frame), begin: frame.begin, end: frame.end, grid: frame.grid?.map(decode),
        }))
        const result = await storyboardFiles(record.title, step.episode ?? '', frames, parseStoryboard(artifact, frames.length))
        for (const file of result) {
          const name = file.name.endsWith('.jpg') ? storyName(record.title, step.number ?? 1) : storyDetailsName(step.number ?? 1)
          files.push({ ...file, name })
        }
      }
    }
    for (const episode of record.storyboardEpisodes ?? []) {
      episode.state = succeeded.some(({ episode: name }) => name === episode.episode) ? 'done' : 'failed'
    }
    return await publish(record, output.directory, files, succeeded.length !== record.steps.length)
  } catch (error) {
    for (const episode of record.storyboardEpisodes ?? []) episode.state = 'working'
    return persist({ ...record, run: { ...record.run, message: message(error) } })
  } finally {
    operating.delete(id)
  }
}

export function registerMaterialsIpc(window: BrowserWindow, preview: (file: string) => string): void {
  const channels: (keyof MaterialOperations)[] = []
  let refreshing = false
  let closed = false
  const videoQuotes = new Map<string, { record: StoredRun; quote: MaterialQuote; license: string; timer: NodeJS.Timeout }>()
  async function discardVideoQuote(id: string) {
    const pending = videoQuotes.get(id)
    if (!pending) return
    videoQuotes.delete(id)
    clearTimeout(pending.timer)
    if (pending.license === licensing.currentLicenseID()) await discardMaterialQuote(pending.quote, randomUUID()).catch(() => undefined)
  }
  async function refreshCloudRuns(): Promise<void> {
    if (refreshing) return
    refreshing = true
    try {
      const pending = database().prepare(`
        SELECT id FROM material_run WHERE json_extract(state_json, '$.run.state') = 'working'
          AND (json_extract(state_json, '$.license') IS NULL OR json_extract(state_json, '$.license') = ?)
        ORDER BY created_at
      `).all(licensing.currentLicenseID() ?? null)
      for (const row of pending) {
        if (closed) return
        if (typeof row.id === 'string') await checkRun(row.id)
      }
    } finally {
      refreshing = false
    }
  }
  function handle<C extends keyof MaterialOperations>(channel: C, action: (input: MaterialOperations[C][0]) => MaterialOperations[C][1] | Promise<MaterialOperations[C][1]>): void {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, input: MaterialOperations[C][0]): Promise<IPCResult<MaterialOperations[C][1]>> => {
      const request_id = randomUUID()
      if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
        return { request_id, error: { message: '该窗口无权管理制作材料' } }
      }
      try { return { request_id, data: await action(input) } } catch (error) {
        return { request_id, error: { message: message(error) } }
      }
    })
    channels.push(channel)
  }
  handle('controller/materials/inspect', ({ dramaId }) => inspect(dramaId))
  handle('controller/materials/previewPoster', async ({ dramaId, versionId }) => readOverviewPoster(await overviewSource(dramaId), versionId))
  handle('controller/materials/overviewVersions', async ({ dramaId, kind }) => listOverviewVersions(await overviewSource(dramaId), kind))
  handle('controller/materials/selectOverviewVersion', async ({ dramaId, kind, versionId }) => {
    if (kind !== 'poster' && kind !== 'synopsis') throw new Error('版本类型无效')
    if (typeof versionId !== 'string' || !versionId) throw new Error('版本标识无效')
    const source = await overviewSource(dramaId)
    const available = kind === 'poster' ? await readOverviewPoster(source, versionId)
      : (await listOverviewVersions(source, kind)).items.some(({ id }) => id === versionId)
    if (!available) throw new Error('该版本已移动或不可读取')
    return saveOverviewVersion(dramaId, kind, versionId)
  })
  handle('controller/materials/analyzeNovel', async ({ dramaId }) => analyzeOriginalNovel((await dramaSource(dramaId)).source))
  handle('controller/materials/saveNovel', async ({ dramaId, novel }) => {
    await dramaSource(dramaId)
    return saveNovel(dramaId, novel)
  })
  handle('controller/materials/searchNovel', async ({ dramaId, clues }): Promise<true> => {
    const { entry } = await dramaSource(dramaId)
    const url = new URL('https://www.baidu.com/s')
    const keywords = typeof clues === 'string' ? clues.trim().slice(0, 120) : ''
    url.searchParams.set('wd', [entry.drama.name, keywords, '短剧 改编 原著小说'].filter(Boolean).join(' '))
    await shell.openExternal(url.href)
    return true
  })
  handle('controller/materials/openDramaDirectory', async ({ dramaId }): Promise<true> => {
    const { source } = await dramaSource(dramaId)
    if (!source || !(await lstat(source)).isDirectory()) throw new Error('素材目录无法打开，请检查是否已移动')
    if (await shell.openPath(source)) throw new Error('无法打开素材目录')
    return true
  })
  handle('controller/materials/list', ({ dramaId, scope }) => listRuns(dramaId, scope))
  handle('controller/materials/start', start)
  handle('controller/materials/startRemakeTitle', ({ id, originalTitle }) =>
    start({ dramaId: id, kind: 'title' }, remakeTitleSource(window, id, originalTitle)))
  handle('controller/materials/check', ({ id }) => checkRun(id))
  handle('controller/materials/storyboardProgress', ({ dramaId }) => storyboardProgress(dramaId))
  handle('controller/materials/readStoryboard', readStoryboard)
  handle('controller/materials/readWorkflow', (input) => readStoryboardWorkflow(input, preview))
  handle('controller/materials/listWorkflows', ({ dramaId, assetDetails }) => listStoryboardWorkflows(dramaId, assetDetails))
  handle('controller/materials/startWorkflow', (input) => startStoryboardWorkflow(input, preview))
  handle('controller/materials/controlWorkflow', (input) => controlStoryboardWorkflow(input, preview))
  handle('controller/materials/savePhysicalCuts', (input) => savePhysicalCuts(input, preview))
  handle('controller/materials/whiteModelRuntime', () => whiteModelStatus())
  handle('controller/materials/whiteModelPrice', readStoryboardPrice)
  handle('controller/materials/installWhiteModelRuntime', async ({ source }) => {
    if (source === 'download') return installWhiteModelBlender()
    if (source !== 'archive') throw new Error('白模组件来源无效')
    const choice = await dialog.showOpenDialog(window, { title: '导入官方 Blender ' + whiteModelStatus().version + ' Windows x64 ZIP',
      properties: ['openFile'], filters: [{ name: 'Blender 官方便携包', extensions: ['zip'] }] })
    return choice.canceled || !choice.filePaths[0] ? null : installWhiteModelBlender(choice.filePaths[0])
  })
  handle('controller/materials/reviewWhiteModel', (input) => reviewWhiteModel(input, preview))
  handle('controller/materials/exportWhiteModel', (input) => exportWhiteModel(window, input))
  handle('controller/materials/saveAdaptationReview', (input) => saveAdaptationReview(input, preview))
  handle('controller/materials/readPipelineProject', ({ dramaId }) => readPipelineProject(dramaId))
  handle('controller/materials/sourceEpisodeFormats', ({ dramaId }) => sourceEpisodeFormats(dramaId))
  handle('controller/materials/listPipelineTitles', listPipelineTitles)
  handle('controller/materials/savePipelineProject', ({ dramaId, project, styleSelection }) => savePipelineProject(dramaId, project, styleSelection))
  handle('controller/materials/exportPipelineVideo', (input) => exportPipelineVideo(window, input))
  handle('controller/materials/exportDramaAnalysis', (input) => exportDramaAnalysis(window, input))
  handle('controller/materials/getStoryboardProject', ({ dramaId }) => getStoryboardProject(dramaId))
  handle('controller/materials/saveStoryboardProject', ({ dramaId, project }) => saveStoryboardProject(dramaId, project))
  handle('controller/materials/quoteShotVideo', async (input) => {
    const { dramaId, outputId, episode, index, prompt, duration, aspectRatio, useReference } = input
    if (!Number.isInteger(index) || index < 0 || index >= 12 || typeof prompt !== 'string' ||
      !prompt.trim() || [...prompt].length > 4000 || !Number.isInteger(duration) || duration < 2 || duration > 12 ||
      !['9:16', '16:9', '1:1'].includes(aspectRatio) || typeof useReference !== 'boolean') throw new Error('镜头视频参数无效')
    const license = licensing.currentLicenseID()
    if (!license) throw new Error('请先激活工作台')
    const [file, details, { title }] = await Promise.all([resolveOutputEpisode(input), findStoryDetails(input), dramaSource(dramaId)])
    const shot = details?.frames[index]
    if (!shot || typeof shot.atSeconds !== 'number' || !Number.isFinite(shot.atSeconds) || shot.atSeconds < 0 || shot.atSeconds > 86400) {
      throw new Error('该镜头暂无可用的分镜分析')
    }
    const assets: MaterialAsset[] = useReference
      ? [{ purpose: 'reference_image', mime: 'image/png', bytes: await frameAt(file, shot.atSeconds) }] : []
    if (licensing.currentLicenseID() !== license) throw new Error('激活账号已切换，请重新发起生成')
    const style = readPipelineProject(dramaId).stylePreset
    const referenceDirection = style?.id === 'source' ? '参考帧提供主体、构图和原剧视觉风格。' : '参考帧提供主体和构图。画面呈现遵循下列风格。'
    const finalPrompt = style ? composeVisualPrompt(prompt, style, 'video', useReference ? referenceDirection : '') : prompt.trim()
    const quote = await createMaterialQuote('video_generation', title, duration, assets, {
      prompt: finalPrompt, duration_ms: duration * 1000, aspect_ratio: aspectRatio,
    }, license)
    const id = randomUUID()
    const record: StoredRun = {
      title, outputId, source: [useReference ? '镜头提示词与成片参考帧' : '镜头提示词', style && `风格：${style.name} v${style.version}`].filter(Boolean).join(' · '),
      run: { id, dramaId, shot: { dramaId, outputId, episode, index, duration, aspectRatio },
        kind: 'shot_video', mode: 'ai', state: 'working', createdAt: '',
        amount: quote.amount, billingUnit: 'cny_micros' },
      steps: [{ id: randomUUID(), quote }],
    }
    if (closed) {
      await discardMaterialQuote(quote, randomUUID(), license).catch(() => undefined)
      throw new Error('工作台已关闭')
    }
    const timer = setTimeout(() => { void discardVideoQuote(id) }, Math.max(0, Date.parse(quote.expiresAt) - Date.now())).unref()
    videoQuotes.set(id, { record, quote, license, timer })
    return { id, amount: quote.amount, expiresAt: quote.expiresAt }
  })
  handle('controller/materials/confirmShotVideo', async ({ id }) => {
    const pending = videoQuotes.get(id)
    if (!pending || pending.license !== licensing.currentLicenseID() || Date.parse(pending.quote.expiresAt) <= Date.now()) {
      throw new Error('报价已失效，请重新获取')
    }
    pending.record.run.createdAt = new Date().toISOString()
    persist(pending.record)
    videoQuotes.delete(id)
    clearTimeout(pending.timer)
    return checkRun(id)
  })
  handle('controller/materials/discardShotVideo', async ({ id }): Promise<true> => {
    await discardVideoQuote(id)
    return true
  })
  handle('controller/materials/previewShotVideo', async ({ id }) => {
    const { run } = findRun(id)
    if (run.kind !== 'shot_video' || run.state !== 'done' || !run.directory) throw new Error('镜头视频尚未生成')
    const file = path.join(run.directory, '镜头视频.mp4')
    if (await realpath(file).catch(() => undefined) !== file || !(await lstat(file)).isFile()) throw new Error('镜头视频已移动或删除')
    return preview(file)
  })
  handle('controller/materials/revealQualification', async ({ dramaId, name }): Promise<true> => {
    const { source } = await dramaSource(dramaId)
    if (!source || !(await qualificationFiles(source)).includes(name)) throw new Error('资质文件已移动或删除')
    shell.showItemInFolder(path.join(source, name))
    return true
  })
  handle('controller/materials/open', async ({ id }): Promise<true> => {
    const { run } = findRun(id)
    if ((run.state !== 'done' && run.state !== 'partial') || !run.directory || !(await lstat(run.directory).catch(() => undefined))?.isDirectory()) {
      throw new Error('制作材料目录已移动或删除')
    }
    const error = await shell.openPath(run.directory)
    if (error) throw new Error('无法打开制作材料目录')
    return true
  })
  const timer = setInterval(() => {
    void refreshCloudRuns().catch(() => undefined)
  }, 12000)
  timer.unref()
  window.once('closed', () => {
    for (const id of videoQuotes.keys()) void discardVideoQuote(id)
    closed = true
    clearInterval(timer)
    channels.forEach((channel) => ipcMain.removeHandler(channel))
  })
}
