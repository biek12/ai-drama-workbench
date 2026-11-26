import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, lstat, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, dialog, type BrowserWindow } from 'electron'
import type { OutputEpisodeSelection } from '../../shared/production'
import { newStoryboardWorkflow, pipelineGenres, pipelineStages, qualityLabels, stagesThrough, storyboardOriginal, summarizeWorkflow, type PipelineProject, type ReverseScript, type StoryboardWorkflow, type StoryboardWorkflowOperations, type TimedDialogue, type WorkflowShot, type WorkflowStage, type WorkflowSummary } from '../../shared/storyboard-workflow'
import { composeVisualPrompt, systemStyles, sourceStyle, visualStyleDirection } from '../../shared/style-presets'
import { CloudError } from './cloud'
import { createMaterialQuote, discardMaterialQuote, readMaterialJob, submitMaterialQuote, type MaterialQuote } from './material-cloud'
import { frameAt, readEpisodeDialogue, readMaterialFile } from './material-media'
import { resolveStoryboardEpisode } from './media-ipc'
import { decodeVideo, extractSpeechTrack, fileDigest, mediaTool, probeVideo } from './production-media'
import { database } from './settings-store'
import { getLibraryDrama } from './drama-library-store'
import { licensing } from './license-session'
import { StoryboardRunner } from './storyboard-runner'
import { indexNovel, shotIntervals } from './storyboard-local'
import { projectAssetDirections } from './personal-asset-store'
import { executePipelineStage, PipelineArtifactError, readPipelineProject, recordPipelineGenre } from './script-pipeline'
import { resolveStylePreset } from './style-presets'
import { buildReverseScript, mergeRecognizedDialogue, parseScriptSubtitles, renderReverseScript } from './storyboard-script'
import { recognizeLocalDialogue } from './script-recognition'

interface CloudWork { key: string; requestId: string; quote: MaterialQuote; jobId?: string; failed?: boolean }
interface DialogueEvidence { cues: TimedDialogue[]; source: ReverseScript['dialogueSource']; audio: boolean }
interface StoredWorkflow extends StoryboardWorkflow {
  license: string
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
  dialogueEvidence?: DialogueEvidence
  adaptationInput?: { text: string; edited: boolean; assetDirections: string }
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const keyFor = (input: OutputEpisodeSelection, license?: string) => hash(JSON.stringify(license
  ? [license, input.dramaId, input.outputId, input.episode] : [input.dramaId, input.outputId, input.episode]))
const text = (value: unknown, maximum = 4000) => typeof value === 'string' ? value.trim().slice(0, maximum) : ''
const rootFor = (value: StoredWorkflow) => path.join(app.getPath('userData'), 'workbench-data', 'storyboard', value.id)

function storage() {
  const db = database()
  db.exec('CREATE TABLE IF NOT EXISTS storyboard_workflow (id TEXT PRIMARY KEY, drama_id TEXT NOT NULL, value TEXT NOT NULL)')
  return db
}
function persist(value: StoredWorkflow) {
  storage().prepare('INSERT INTO storyboard_workflow (id, drama_id, value) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value')
    .run(value.id, value.dramaId, JSON.stringify(value))
}
function load(input: OutputEpisodeSelection): StoredWorkflow | undefined {
  const license = licensing.currentLicenseID()
  if (!license) return
  for (const id of [keyFor(input, license), keyFor(input)]) {
    const current = runner.current(id)
    if (current?.license === license) return current
    const row = storage().prepare('SELECT value FROM storyboard_workflow WHERE id = ?').get(id)
    const saved = typeof row?.value === 'string' ? JSON.parse(row.value) as StoredWorkflow : undefined
    if (saved?.license === license) {
      saved.stylePreset ??= systemStyles.find(({ id }) => id === saved.style) ?? sourceStyle
      for (const [key, label] of pipelineStages) {
        if (!saved.stages.some((stage) => stage.key === key)) saved.stages.push({ key, label, state: 'pending' })
      }
      return saved
    }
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

/** 报价及提交幂等键都在提交前写入 SQLite；网络超时后继续查询同一云端作业。 */
async function cloud(value: StoredWorkflow, key: string, kind: 'storyboard' | 'video_generation' | 'image_generation' | 'speech_to_text',
  duration: number, assets: Parameters<typeof createMaterialQuote>[3], input: Record<string, unknown>, checkpoint: () => void) {
  if (value.license !== licensing.currentLicenseID()) throw new Error('当前激活账号已变化，请切回创建本任务的账号后继续')
  let work = value.cloud[key]
  if (!work) {
    const quote = await createMaterialQuote(kind, value.episode, duration, assets, input)
    if (value.reserved + quote.amount > value.budget) {
      await discardMaterialQuote(quote, randomUUID()).catch(() => undefined)
      throw new Error('本集报价累计超过自动生成预算，已保留当前进度。可提高预算后继续。')
    }
    work = { key, quote, requestId: randomUUID() }
    value.cloud[key] = work
    value.reserved += quote.amount
    checkpoint()
  }
  if (work.failed) throw new Error('该云端作业已失败，请使用“重试当前步骤”')
  const pausing = () => value.state === 'pausing'
  if (pausing()) return undefined
  if (!work.jobId) {
    try { work.jobId = await submitMaterialQuote(work.quote, work.requestId) }
    catch (cause) {
      if (cause instanceof CloudError && ['QUOTE_EXPIRED', 'QUOTE_CHANGED', 'PROVIDER_CHANGED', 'PROVIDER_UNAVAILABLE', 'INSUFFICIENT_QUOTA', 'AI_BUDGET_UNAVAILABLE'].includes(cause.code)) {
        work.failed = true
        value.reserved -= work.quote.amount
        checkpoint()
      }
      throw cause
    }
    checkpoint()
  }
  const deadline = Date.now() + 3 * 60 * 60_000
  while (!pausing()) {
    const maximum = { video_generation: 256, image_generation: 20, storyboard: 2, speech_to_text: 2 }[kind]
    const result = await readMaterialJob(work.jobId, true, maximum * 1024 * 1024)
    if (result.state === 'succeeded' && result.artifact) return result.artifact
    if (['failed', 'canceled'].includes(result.state)) {
      work.failed = true
      checkpoint()
      throw new Error(result.diagnostic || '云端作业失败')
    }
    if (result.state === 'reconciling') throw new Error('云端作业待对账，重试时会查询原作业')
    if (Date.now() >= deadline) throw new Error('等待云端作业超时，重试时会查询原作业')
    await delay(3000)
  }
  return undefined
}

async function episodeDialogue(file: string, value: StoredWorkflow, checkpoint: () => void): Promise<DialogueEvidence | undefined> {
  const pausing = () => value.state === 'pausing'
  const durationMs = Math.round(value.duration! * 1000)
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

async function execute(stage: WorkflowStage, value: StoredWorkflow, checkpoint: () => void): Promise<string | void> {
  const file = await source(value)
  const root = rootFor(value)
  await mkdir(root, { recursive: true })
  if (stage === 'source') {
    const info = await probeVideo(file)
    value.duration = info.seconds
    value.sourceHash = (await fileDigest(file)).sha256
    const ratio = info.width / info.height
    value.aspectRatio = ratio > 1.15 ? '16:9' : ratio < 0.85 ? '9:16' : '1:1'
    checkpoint()
  } else if (stage === 'cuts') {
    if (!value.intervals) {
      const { stderr } = await mediaTool('ffmpeg', ['-nostdin', '-nostats', '-v', 'info', '-threads', '2', '-i', file, '-map', '0:V:0', '-an',
        '-vf', "setpts=PTS-STARTPTS,scale=320:-2,select='gt(scene,0.32)',showinfo", '-f', 'null', '-'], 300000)
      value.intervals = shotIntervals(value.duration!, Array.from(stderr.toString().matchAll(/pts_time:([0-9.]+)/g), (match) => Number(match[1])))
      checkpoint()
    }
    for (const [index, [begin, end]] of value.intervals.entries()) {
      if (value.state === 'pausing') return
      const id = hash(value.id + ':' + index).slice(0, 24)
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
      value.images[id] = { main, grid: images }
      value.shots.push({ id, atSeconds, beginSeconds: begin, endSeconds: end, grid, description: '', characters: [], views: [] })
      checkpoint()
    }
  } else if (stage === 'analysis') {
    const classify = value.outputId === storyboardOriginal && !readPipelineProject(value.dramaId).detectedGenre
    for (const [index, shot] of value.shots.entries()) {
      if (value.state === 'pausing') return
      if (value.analyzed.includes(shot.id)) continue
      const images = value.images[shot.id]!
      const previous = value.shots[index - 1]
      const cloudKey = 'analysis:' + (value.pipelineVersions?.script ?? 0) + ':' + shot.id
      const jobKey = value.pipelineVersions?.script ? cloudKey : 'analysis:' + shot.id
      const artifact = await cloud(value, jobKey, 'storyboard', shot.endSeconds! - shot.beginSeconds!,
        await Promise.all([images.main, ...images.grid].map(async (name) => ({ bytes: await readFile(path.join(root, name)), purpose: 'storyboard_frame' as const, mime: 'image/png' }))),
        { title: getLibraryDrama(value.dramaId)?.drama.name, episode: value.episode, timestamps: [shot.atSeconds, ...shot.grid.map((frame) => frame.atSeconds)],
          instruction: [
            '这五张图属于同一镜头：主画面、起幅、动作A、动作B、落幅。结合时序分析，返回 JSON {shots:[{description,location,startsScene,scene,roles,prompt,scale,angle,camera,views,characters}]}，shots 仅一项。',
            'location 是简短场地名。仍在同一物理场地时沿用上一镜的名称，光线、景别或角度变化不等于换场。证据不足时留空。',
            '只有存在明确换场或明显的时间跳跃，startsScene 才为 true。存疑时为 false。',
            ...(previous ? [`上一镜场地和动作：${previous.location ?? ''} · ${previous.description.slice(0, 240)}`] : []),
            'description 概括动作与背景。views 是四项字符串，分别对应起幅、动作A、动作B、落幅。每项只记录该参考图能支持的景别、机位、动作和背景，信息不足填空字符串。',
            'characters 为 {id,name,appearance,wardrobe} 数组，已知人物沿用目录 id，陌生人物用新的短代号，未知姓名使用外观代称。',
            'roles 分述主要人物和配角的外观和衣装。scale 景别、angle 角度、camera 运镜。prompt 描述该镜头的主体、动作与镜头语言，共用的重制风格会在生成时添加。不得根据静帧编造台词、配乐、原著或质量评分。',
            ...(classify ? [`在 shots[0] 中附加 genre。结合原剧名和镜头内容，从${pipelineGenres.join('、')}中选出最符合原剧的一项，证据不足时留空。`] : []),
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
      if (parsed?.shots?.length !== 1 || !text(result?.description)) {
        value.cloud[jobKey]!.failed = true
        checkpoint()
        throw new Error('云端画面分析没有返回该镜头的结构化描述')
      }
      const genreHint = pipelineGenres.find((genre) => genre === text(result.genre, 30))
      const rawViews: unknown[] = Array.isArray(result.views) ? result.views : []
      const viewsMatchFrames = rawViews.length === shot.grid.length && rawViews.every((item) => typeof item === 'string')
      Object.assign(shot, { description: text(result.description), location: text(result.location, 100), scene: text(result.scene), roles: text(result.roles), prompt: text(result.prompt), analysisPrompt: text(result.prompt), genreHint,
        startsScene: result.startsScene === true, viewsMatchFrames,
        scale: text(result.scale, 40), angle: text(result.angle, 40), camera: text(result.camera, 80),
        views: rawViews.slice(0, 12).map((item) => text(item, 1600)) })
      for (const item of Array.isArray(result.characters) ? result.characters.slice(0, 20) : []) {
        if (!text(item?.name, 100) || !text(item?.id, 60)) continue
        const rawId = text(item.id, 60)
        const id = value.characters.some((character) => character.id === rawId) ? rawId : hash(value.dramaId + ':' + rawId).slice(0, 24)
        if (!value.characters.some((character) => character.id === id)) value.characters.push({ id, name: text(item.name, 100), appearance: text(item.appearance, 2000), wardrobe: text(item.wardrobe, 2000) })
        if (!shot.characters.includes(id)) shot.characters.push(id)
      }
      value.analyzed.push(shot.id)
      checkpoint()
    }
  } else if (stage === 'script') {
    const pauseRequested = () => value.state === 'pausing'
    const evidence = await episodeDialogue(file, value, checkpoint)
    if (!evidence || pauseRequested()) return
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
    value.script = renderReverseScript(reverseScript, value.shots)
    if (value.outputId === storyboardOriginal) {
      const hints = value.shots.flatMap(({ genreHint }) => genreHint ? [genreHint] : [])
      const genre = pipelineGenres.find((candidate) => {
        const votes = hints.filter((hint) => hint === candidate).length
        return votes >= Math.min(2, value.shots.length) && votes > hints.length / 2
      })
      if (genre) recordPipelineGenre(value.dramaId, value.license, genre)
    }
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
    const directions = projectAssetDirections(value.license, value.dramaId)
    for (const shot of value.shots) {
      const characters = value.characters.filter((item) => shot.characters.includes(item.id))
      shot.analysisPrompt ||= shot.prompt || shot.description
      const style = value.stylePreset ?? sourceStyle
      shot.prompt = composeVisualPrompt([shot.analysisPrompt,
        characters.map((item) => `@${item.name}：${item.appearance}；服装：${item.wardrobe}`).join('\n'),
        directions, shot.views.join('\n'), '角色外观和服装一致，手部结构自然，光影连贯，材质符合选定风格。'].filter(Boolean).join('\n'),
      style, 'video', style.id === 'source' ? '参考图提供原剧的角色、构图和视觉风格。' : '参考图提供角色和构图；按下列风格重制画面。')
    }
  } else if (stage === 'generation') {
    for (const shot of value.shots) {
      if (value.state === 'pausing') return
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
    }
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
      value.adaptationInput = { text: edited || value.script, edited: !!edited, assetDirections: projectAssetDirections(value.license, value.dramaId).slice(0, 2400) }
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
const runner = new StoryboardRunner<StoredWorkflow>(persist, execute)

function publicValue(value: StoredWorkflow, preview: (file: string) => string): StoryboardWorkflow {
  const { images } = value
  const result: StoryboardWorkflow = { id: value.id, dramaId: value.dramaId, outputId: value.outputId, episode: value.episode, revision: value.revision,
    state: value.state, through: value.through, style: value.style, stylePreset: value.stylePreset, budget: value.budget, reserved: value.reserved, createdAt: value.createdAt, updatedAt: value.updatedAt,
    stages: value.stages, characters: value.characters, shots: [], script: value.script, reverseScript: value.reverseScript, error: value.error }
  const root = rootFor(value)
  const pipeline = value.pipeline
  const media = (file?: string) => file ? preview(path.join(root, file)) : undefined
  return { ...structuredClone(result), preview: media(value.preview),
    pipeline: pipeline && { ...structuredClone(pipeline), preview: media(pipeline.preview),
      assets: pipeline.assets.map((asset) => ({ ...asset, image: media(asset.image) })),
      boards: pipeline.boards.map((board) => ({ ...board, image: media(board.image), video: media(board.video) })) },
    shots: value.shots.map((shot) => ({ ...structuredClone(shot), image: images[shot.id] ? preview(path.join(root, images[shot.id]!.main)) : undefined,
      grid: shot.grid.map((frame, index) => ({ ...frame, image: images[shot.id]?.grid[index] ? preview(path.join(root, images[shot.id]!.grid[index]!)) : undefined })),
      generatedGrid: shot.generatedGrid?.map((frame, index) => ({ ...frame, image: preview(path.join(root, `${shot.id}-result-${index}.png`)) })),
      video: shot.video ? { ...shot.video, url: preview(path.join(root, `${shot.id}.mp4`)) } : undefined })) }
}
export async function readStoryboardWorkflow(input: OutputEpisodeSelection, preview: (file: string) => string) {
  const value = load(input)
  if (!value) return null
  if (value.state === 'running' && !runner.current(value.id)) runner.start(value)
  if (value.state === 'pausing' && !runner.current(value.id)) { value.state = 'paused'; runner.checkpoint(value) }
  return publicValue(value, preview)
}
const scriptReady = (value: StoredWorkflow) => value.stages.some(({ key, state }) => key === 'script' && state === 'done')

export async function startStoryboardWorkflow(input: StoryboardWorkflowOperations['controller/materials/startWorkflow'][0], preview: (file: string) => string) {
  await resolveStoryboardEpisode(input)
  if (!Number.isSafeInteger(input.budget) || input.budget <= 0 || input.budget > 10_000_000_000) throw new Error('自动生成预算无效')
  if (input.transcribe !== undefined && (typeof input.transcribe !== 'boolean' || input.through !== 'script')) throw new Error('云端对白识别选项无效')
  if (input.through && input.through !== 'script' && (input.outputId !== storyboardOriginal || !pipelineStages.some(([key]) => key === input.through))) {
    throw new Error('流水线阶段无效')
  }
  const license = licensing.currentLicenseID()
  if (!license) throw new Error('请先激活工作台')
  const existing = load(input)
  if (existing && existing.state !== 'idle') {
    if (runner.current(existing.id)) return publicValue(existing, preview)
    if (existing.style !== input.style) throw new Error('当前任务已开始，请继续使用本任务的风格')
    if (existing.state === 'failed' && existing.through !== input.through &&
      existing.stages.some(({ key, state }) => state === 'failed' && stagesThrough(existing.through).includes(key))) {
      throw new Error('请先重试本集失败的步骤')
    }
    if (input.restart && existing.stages.some(({ key, state }) => key === input.through && (state === 'done' || state === 'unavailable'))) {
      restartPipeline(existing, input.through!)
    }
    if (input.through === 'script' && scriptReady(existing)) return publicValue(existing, preview)
    if (input.transcribe === true) existing.transcribe = true
    else if (input.transcribe === false && !existing.cloud['script-speech:' + (existing.pipelineVersions?.script ?? 0)]) existing.transcribe = false
    if (input.through && input.through !== 'script' && (existing.through !== input.through || input.restart || !existing.pipelineProject)) {
      existing.pipelineProject = readPipelineProject(input.dramaId)
    }
    existing.through = input.through
    existing.budget = Math.max(existing.budget, input.budget)
    if (existing.state === 'failed') clearFailedJobs(existing)
    return publicValue(runner.start(existing), preview)
  }
  const value: StoredWorkflow = { ...newStoryboardWorkflow({ dramaId: input.dramaId, outputId: input.outputId, episode: input.episode }, keyFor(input, license), input.style, input.budget),
    through: input.through, license, stylePreset: resolveStylePreset(license, input.style), cloud: {}, analyzed: [], images: {}, transcribe: input.transcribe,
    pipelineProject: input.through && input.through !== 'script' ? readPipelineProject(input.dramaId) : undefined }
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
  if (input.action === 'pause') return publicValue(runner.pause(value), preview)
  if (value.state === 'running' || value.state === 'pausing') return publicValue(value, preview)
  if (input.action === 'retry') {
    // 仅明确失败的云端作业重新报价；网络超时、下载失败沿用原作业。
    clearFailedJobs(value)
    for (const stage of value.stages) if (stage.state === 'unavailable') stage.state = 'pending'
  }
  return publicValue(runner.start(value), preview)
}

function restartPipeline(value: StoredWorkflow, target: NonNullable<StoryboardWorkflow['through']>) {
  const affected: WorkflowStage[] = target === 'script'
    ? ['analysis', 'script', ...pipelineStages.map(([key]) => key)]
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
    value.dialogueEvidence = undefined
    value.transcribe = undefined
    value.characters = []
    for (const shot of value.shots) {
      shot.characters = []
      shot.genreHint = undefined
      shot.location = undefined
      shot.startsScene = undefined
      shot.viewsMatchFrames = undefined
      shot.dialogue = undefined
    }
  }
  if (affected.includes('adaptation')) value.adaptationInput = undefined
  if (!value.pipeline) return
  if (affected.includes('adaptation')) {
    value.pipeline.adaptation = undefined
    value.pipeline.adaptationSource = undefined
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

function clearFailedJobs(value: StoredWorkflow) {
  for (const [key, work] of Object.entries(value.cloud)) if (work.failed) delete value.cloud[key]
}

export function listStoryboardWorkflows(dramaId: string): WorkflowSummary[] {
  if (typeof dramaId !== 'string' || !getLibraryDrama(dramaId)) throw new Error('找不到这部剧')
  const rows = storage().prepare('SELECT value FROM storyboard_workflow WHERE drama_id = ?').all(dramaId)
  const license = licensing.currentLicenseID()
  return rows.map((row) => JSON.parse(String(row.value)) as StoredWorkflow).filter((value) => value.license === license).map((stored) => {
    if (stored.outputId !== storyboardOriginal || !['running', 'pausing'].includes(stored.state)) return summarizeWorkflow(stored)
    const value = load(stored) ?? stored
    if (!runner.current(value.id)) {
      if (value.state === 'running') runner.start(value)
      if (value.state === 'pausing') {
        value.state = 'paused'
        runner.checkpoint(value)
      }
    }
    return summarizeWorkflow(value)
  })
}
