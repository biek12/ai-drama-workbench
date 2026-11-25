import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileDigest, mediaTool, probeVideo } from './production-media'
import type { SourceVideo } from './transcode'
import type { VideoProcessor } from './video-processing'

const fps = 24
const micros = (frame: number) => Math.round(frame * 1_000_000 / fps)
const uid = () => randomUUID().toUpperCase()
const portable = (file: string) => file.split(path.sep).join('/')
const clock = () => Date.now() * 1000
const range = (start: number, duration: number) => ({ start, duration })
const json = (file: string, data: unknown) => writeFile(file, JSON.stringify(data), { encoding: 'utf8', flag: 'wx' })

type Material = { id: string; type: string; duration?: number; path?: string; width?: number; height?: number; [key: string]: unknown }
type TrackType = 'video' | 'audio' | 'text'

function segment(material: Material, start: number, duration: number, sourceStart: number | null, extras: string[], alpha = 1) {
  return {
    id: uid(), material_id: material.id, extra_material_refs: extras, speed: 1,
    source_timerange: sourceStart === null ? null : range(sourceStart, duration), target_timerange: range(start, duration),
    render_timerange: range(0, 0), volume: material.type === 'video' && material.has_audio ? 0 : 1, last_nonzero_volume: 1,
    visible: true, reverse: false, is_tone_modify: false, track_attribute: 0, track_render_index: 0,
    render_index: material.type === 'text' ? 14_000 : 0, common_keyframes: [], keyframe_refs: [],
    clip: material.type === 'extract_music' ? null : {
      alpha, rotation: 0, scale: { x: 1, y: 1 }, flip: { horizontal: false, vertical: false },
      transform: { x: 0, y: material.type === 'text' ? -0.73 : 0 },
    },
    uniform_scale: { on: true, value: 1 }, enable_adjust: true, enable_lut: true, enable_color_curves: true,
    enable_color_wheels: true, hdr_settings: null,
  }
}

function track(type: TrackType, segments: ReturnType<typeof segment>[]) {
  return { type, segments, id: uid(), attribute: 0, flag: 0, name: '', is_default_name: true }
}

function cutPlan(frames: number, scenes: number[]): number[] {
  const count = Math.max(1, Math.min(35, Math.round(frames / (5 * fps))))
  const marks = [0]
  for (let i = 1; i < count; i++) {
    const ideal = Math.round(frames * i / count)
    const nearby = scenes.filter((frame) => frame > marks.at(-1)! + fps && Math.abs(frame - ideal) <= fps * 1.5)
      .sort((a, b) => Math.abs(a - ideal) - Math.abs(b - ideal))[0]
    marks.push(nearby ?? ideal)
  }
  return [...marks, frames]
}

async function scanScenes(source: SourceVideo, frames: number, signal: AbortSignal) {
  if (frames < 8 * fps) return []
  let best: number[] = []
  for (const threshold of [0.30, 0.18, 0.10]) {
    const result = await mediaTool('ffmpeg', [
      '-nostdin', '-v', 'info', '-threads', '2', '-i', source.file, '-an',
      '-vf', `scale=160:-2,fps=10,select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-',
    ], 90_000, { signal }).catch(() => undefined)
    signal.throwIfAborted()
    const points = Array.from(result?.stderr.toString('utf8').matchAll(/pts_time:([\d.]+)/g) ?? [],
      (match) => Math.round(Number(match[1]) * fps)).filter((frame) => frame >= fps && frame <= frames - fps)
    if (points.length > best.length) best = [...new Set(points)]
    if (best.length >= Math.floor(frames / (6 * fps))) break
  }
  return best
}

function srtTime(value: string): number {
  const [h, m, s, ms] = value.split(/[:,.]/).map(Number)
  return ((h! * 3600 + m! * 60 + s!) * 1000 + ms!) * 1000
}

async function readCaptions(source: SourceVideo, duration: number, signal: AbortSignal) {
  const captionSource = source.captionSource ?? source.file
  const sidecar = source.captions ?? path.join(path.dirname(captionSource), path.parse(captionSource).name + '.srt')
  const sidecarInfo = await lstat(sidecar).catch(() => undefined)
  const local = sidecarInfo?.isFile() && sidecarInfo.size <= 2_000_000 ? await readFile(sidecar, 'utf8').catch(() => '') : ''
  const extracted = local.trim() || (await mediaTool('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', captionSource, '-map', '0:s:0', '-c:s', 'srt', '-f', 'srt', '-',
  ], 30_000, { signal }).catch(() => undefined))?.stdout.toString('utf8') || ''
  signal.throwIfAborted()
  return extracted.trim().split(/\r?\n\s*\r?\n/).flatMap((item) => {
    const match = item.match(/(\d{2}:\d{2}:\d{2}[,.]\d{3})\s+-->\s+(\d{2}:\d{2}:\d{2}[,.]\d{3})[^\n]*\n([\s\S]+)/)
    if (!match) return []
    const start = srtTime(match[1]!)
    const end = Math.min(duration, srtTime(match[2]!))
    const text = match[3]!.replace(/<\/?(?:i|b|u|font)\b[^>]*>/gi, '').trim()
    return text && end > start ? [{ start, end, text }] : []
  }).sort((a, b) => a.start - b.start)
}

function validateTimeline(tracks: ReturnType<typeof track>[], materials: Record<string, Material[]>, duration: number) {
  const byId = new Map(Object.values(materials).flat().map((item) => [item.id, item]))
  for (const lane of tracks) {
    let lastEnd = 0
    for (const clip of lane.segments) {
      const asset = byId.get(clip.material_id)
      const time = clip.target_timerange
      const end = time.start + time.duration
      if (!asset || clip.extra_material_refs.some((reference) => !byId.has(reference)) || time.duration <= 0 || end > duration ||
          (lane.type !== 'text' && time.start !== lastEnd) ||
          (clip.source_timerange && clip.source_timerange.start + clip.source_timerange.duration > (asset.duration ?? 0))) {
        throw new Error('草稿时间线或素材引用校验失败')
      }
      lastEnd = end
    }
    if (lane.type !== 'text' && lastEnd !== duration) throw new Error('草稿音画轨时长不一致')
  }
}

async function registerDraft(root: string, entry: Record<string, unknown>) {
  const index = path.join(root, 'root_meta_info.json')
  let raw: string | undefined
  try {
    raw = await readFile(index, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const current = raw ? JSON.parse(raw.replace(/^\uFEFF/, '')) : { all_draft_store: [], root_path: portable(root), draft_ids: 0 }
  if (!Array.isArray(current?.all_draft_store)) throw new Error('剪映草稿索引格式无法读取')
  const all = [entry, ...current.all_draft_store]
  const temp = path.join(root, `.workbench-index-${uid()}.tmp`)
  try {
    await json(temp, { ...current, all_draft_store: all, draft_ids: all.length })
    const latest = await readFile(index, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (latest !== raw) throw new Error('剪映草稿列表正在更新')
    await rename(temp, index)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
}

export async function createEpisodeDraft(source: SourceVideo, root: string, title: string, directoryName: string, signal: AbortSignal,
  video: VideoProcessor, subtitlesVisible = false) {
  const temp = await mkdtemp(path.join(root, '.workbench-draft-'))
  const output = path.join(root, directoryName)
  const resources = path.join(temp, 'Resources', 'local')
  const resourcePath = (file: string) => portable(path.join(output, 'Resources', 'local', file))
  const notes: string[] = []
  try {
    await mkdir(resources, { recursive: true })
    const id = uid()
    const drafts = { videos: [] as Material[], audios: [] as Material[], texts: [] as Material[], speeds: [] as Material[], canvases: [] as Material[],
      transitions: [], effects: [], stickers: [], filters: [], beats: [], sound_channel_mappings: [], vocal_separations: [] }
    const speeds = () => {
      const speed: Material = { id: uid(), type: 'speed', mode: 0, speed: 1, curve_speed: null }
      drafts.speeds.push(speed)
      return speed.id
    }
    const frames = Math.max(1, Math.round(source.seconds * fps))
    const duration = micros(frames)
    const marks = cutPlan(frames, await scanScenes(source, frames, signal))
    const videos: ReturnType<typeof segment>[] = []
    const localFiles: string[] = []
    const codecNotes = new Set<string>()
    for (let i = 1; i < marks.length; i++) {
      const startFrame = marks[i - 1]!
      const count = marks[i]! - startFrame
      const start = micros(startFrame)
      const length = micros(marks[i]!) - start
      const file = `片段${String(i).padStart(3, '0')}.mp4`
      const dest = path.join(resources, file)
      const { data: info, notes: clipNotes } = await video.render((input, encoding) => [
        '-nostdin', '-v', 'error', '-xerror', '-filter_threads', '2', ...input(source.file), '-threads', '2', '-ss', String(startFrame / fps), '-i', source.file,
        '-map', '0:V:0', '-an', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,tpad=stop_mode=clone:stop_duration=0.1,fps=24',
        '-frames:v', String(count), ...encoding, '-movflags', '+faststart',
      ], { width: source.width, height: source.height, fps, crf: 19, sources: [source.file],
        output: dest, timeout: 300_000, signal }, async () => {
        const clip = await probeVideo(dest, signal)
        if (clip.codec !== 'h264' || Math.abs(clip.seconds - length / 1_000_000) > 0.001) {
          throw new Error(`${file} 编码或时长和切片计划不一致`)
        }
        return clip
      })
      for (const note of clipNotes) codecNotes.add(note)
      const material: Material = { id: uid(), type: 'video', path: resourcePath(file), duration: length, width: info.width, height: info.height,
        has_audio: false, material_name: file, category_name: 'local', local_material_id: '', material_id: '', check_flag: 63487,
        crop_ratio: 'free', crop_scale: 1, crop: { upper_left_x: 0, upper_left_y: 0, upper_right_x: 1, upper_right_y: 0,
          lower_left_x: 0, lower_left_y: 1, lower_right_x: 1, lower_right_y: 1 } }
      const canvas: Material = { id: uid(), type: 'canvas_color', color: '', blur: 0, image: '', source_platform: 0, album_image: '' }
      drafts.videos.push(material)
      drafts.canvases.push(canvas)
      videos.push(segment(material, start, length, 0, [speeds(), canvas.id]))
      localFiles.push(dest)
    }
    notes.push(...codecNotes)
    const tracks = [track('video', videos)]
    if (source.audio) {
      const file = '原声.m4a'
      const dest = path.join(resources, file)
      try {
        await mediaTool('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-i', source.file, '-map', '0:a:0', '-af', 'aresample=44100,apad',
          '-t', String(duration / 1_000_000), '-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-n', dest], 300_000, { signal })
        if (!(await stat(dest)).size) throw new Error('原声文件为空')
        const material: Material = { id: uid(), duration, path: resourcePath(file), type: 'extract_music', name: file,
          category_name: 'local', local_material_id: '', check_flag: 1, wave_points: [] }
        drafts.audios.push(material)
        tracks.push(track('audio', [segment(material, 0, duration, 0, [speeds()])]))
        localFiles.push(dest)
      } catch {
        signal.throwIfAborted()
        await rm(dest, { force: true }).catch(() => undefined)
        notes.push('原声提取失败，本集草稿没有原声音轨')
      }
    }
    const captions = await readCaptions(source, duration, signal)
    const textSegments = []
    for (const caption of captions) {
      // Split subtitles at video cuts so every editable cue stays inside a single source span.
      for (let i = 1; i < marks.length; i++) {
        const start = Math.max(caption.start, micros(marks[i - 1]!))
        const end = Math.min(caption.end, micros(marks[i]!))
        if (end <= start) continue
        const material: Material = { id: uid(), type: 'text', global_alpha: 1, alignment: 1, check_flag: 7, line_feed: 1,
          content: JSON.stringify({ text: caption.text, styles: [{ range: [0, caption.text.length], size: 5,
            fill: { content: { solid: { alpha: 1, color: [1, 1, 1] } } } }] }) }
        drafts.texts.push(material)
        textSegments.push(segment(material, start, end - start, null, [], subtitlesVisible ? 1 : 0))
      }
    }
    if (textSegments.length) tracks.push(track('text', textSegments.sort((a, b) => a.target_timerange.start - b.target_timerange.start)))
    else notes.push('未找到可编辑字幕，已保留原画面')
    validateTimeline(tracks, drafts, duration)

    const docName = 'draft_info.json'
    const doc = path.join(temp, docName)
    const created = clock()
    const platform = { app_id: 3704, app_source: 'lv', app_version: '5.9.0', os: 'windows', device_id: '', hard_disk_id: '', mac_address: '' }
    const width = drafts.videos[0]!.width!
    const height = drafts.videos[0]!.height!
    await json(doc, { id, name: title, duration, fps, version: 360000, new_version: '110.0.0', platform, last_modified_platform: platform,
      create_time: created, update_time: created, canvas_config: { width, height, ratio: 'original', background: null },
      materials: drafts, tracks, keyframes: {}, relationships: [], config: { maintrack_adsorb: true, mute_audio: false } })
    await json(path.join(temp, 'timeline_layout.json'), { activeTimeline: id, dockItems: [{ dockIndex: 0, ratio: 1, timelineIds: [id],
      timelineNames: [title] }], layoutOrientation: 1 })
    const cover = path.join(temp, 'draft_cover.jpg')
    await mediaTool('ffmpeg', ['-nostdin', '-v', 'error', '-ss', String(Math.min(source.seconds * 0.08, 30)), '-i', source.file,
      '-map', '0:V:0', '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '3', '-n', cover], 30_000, { signal })
    const coverResources = path.join(temp, 'Resources', 'cover')
    await mkdir(coverResources)
    await copyFile(cover, path.join(coverResources, `${id}.jpg`))

    const media = [...drafts.videos, ...drafts.audios]
    const materialLibrary = media.map((item) => ({ id: item.id, type: 0, metetype: item.type === 'video' ? 'video' : 'music',
      extra_info: path.posix.basename(item.path!), file_Path: './Resources/local/' + path.posix.basename(item.path!),
      duration: item.duration, height: item.height ?? 0, width: item.width ?? 0, create_time: Math.floor(created / 1_000_000),
      import_time: Math.floor(created / 1_000_000), import_time_ms: created, item_source: 1, md5: '',
      roughcut_time_range: range(0, item.duration!), sub_time_range: range(-1, -1) }))
    const size = (await Promise.all(localFiles.map((file) => stat(file)))).reduce((sum, item) => sum + item.size, 0)
    const meta = { draft_id: id, draft_fold_path: portable(output), draft_root_path: portable(root), draft_name: title,
      draft_cover: 'draft_cover.jpg', draft_new_version: '', draft_type: '', draft_is_invisible: false, draft_is_ai_shorts: false,
      tm_draft_create: created, tm_draft_modified: created, tm_draft_removed: 0, tm_duration: duration,
      draft_timeline_materials_size_: size, draft_materials: [0, 1, 2, 3, 6, 7, 8].map((type) => ({ type, value: type === 0 ? materialLibrary : [] })) }
    await json(path.join(temp, 'draft_meta_info.json'), meta)
    await json(path.join(temp, 'draft_virtual_store.json'), { draft_materials: [], draft_virtual_store: [
      { type: 0, value: [{ category_id: '', id: '', name: '' }] },
      { type: 1, value: materialLibrary.map((asset) => ({ child_id: asset.id, parent_id: '' })) }, { type: 2, value: [] },
    ] })
    const artifact = await fileDigest(doc, signal)
    const sourceNow = await lstat(source.file)
    if (!sourceNow.isFile() || sourceNow.ino !== source.ino || sourceNow.size !== source.bytes || sourceNow.mtimeMs !== source.mtimeMs) {
      throw new Error('源视频在生成草稿期间发生变化')
    }
    signal.throwIfAborted()
    await rename(temp, output)
    try {
      const { draft_materials: _materials, ...summary } = meta
      void _materials
      await registerDraft(root, { ...summary, draft_cover: portable(path.join(output, 'draft_cover.jpg')),
        draft_json_file: portable(path.join(output, docName)), draft_timeline_materials_size: size, streaming_edit_draft_ready: true })
    } catch {
      notes.push('草稿文件已写入，剪映草稿列表登记失败')
    }
    return { ...artifact, output, notes }
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}
