import { lstat, open, readdir } from 'node:fs/promises'
import path from 'node:path'
import { nativeImage } from 'electron'
import { mediaTool } from './production-media'
import { parseScriptSubtitles, scriptSubtitleExtensions } from './storyboard-script'

export async function readMaterialFile(file: string, limit: number): Promise<Buffer> {
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size === 0 || stat.size > limit) throw new Error('素材为空、不可读取或超出大小限制')
  const handle = await open(file, 'r')
  try {
    const bytes = Buffer.alloc(Math.min(stat.size + 1, limit + 1))
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    if (bytesRead !== stat.size) throw new Error('素材读取期间发生变化，请重新扫描')
    return bytes.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

const scriptSubtitleLimit = 2_000_000

export async function readEpisodeDialogue(file: string, durationMs: number) {
  const usable = (bytes?: Buffer) => bytes && bytes.length <= scriptSubtitleLimit
    ? parseScriptSubtitles(bytes).filter(({ startMs }) => startMs < durationMs) : []
  const parsed = path.parse(file)
  for (const extension of scriptSubtitleExtensions) {
    const sidecar = path.join(parsed.dir, parsed.name + extension)
    const bytes = await readMaterialFile(sidecar, scriptSubtitleLimit).catch(() => undefined)
    if (!bytes) continue
    const srt = extension === '.srt' ? bytes : (await mediaTool('ffmpeg', [
      '-nostdin', '-v', 'error', '-i', sidecar, '-map', '0:s:0', '-c:s', 'srt', '-f', 'srt', '-',
    ]).catch(() => undefined))?.stdout
    const cues = usable(srt)
    if (cues.length) return { cues, source: { kind: 'sidecar' as const, label: path.basename(sidecar) }, audio: false }
  }
  const { stdout } = await mediaTool('ffprobe', ['-v', 'error', '-show_entries',
    'stream=index,codec_type,codec_name:stream_tags=language', '-of', 'json', file])
  const { streams = [] } = JSON.parse(stdout.toString()) as {
    streams?: { index: number; codec_type: string; codec_name: string; tags?: { language?: string } }[]
  }
  const textCodecs = new Set(['subrip', 'mov_text', 'ass', 'ssa', 'webvtt', 'text'])
  const chinese = (language?: string) => /^(?:zh|chi|zho|cmn)/i.test(language ?? '')
  const tracks = streams.filter(({ codec_type, codec_name }) => codec_type === 'subtitle' && textCodecs.has(codec_name))
    .sort((a, b) => Number(chinese(b.tags?.language)) - Number(chinese(a.tags?.language)))
  for (const track of tracks) {
    const result = await mediaTool('ffmpeg', ['-nostdin', '-v', 'error', '-i', file,
      '-map', '0:' + track.index, '-c:s', 'srt', '-f', 'srt', '-']).catch(() => undefined)
    const cues = usable(result?.stdout)
    if (cues.length) return { cues, source: { kind: 'embedded' as const, label: '内嵌字幕轨 ' + track.index }, audio: false }
  }
  return { cues: [], audio: streams.some(({ codec_type }) => codec_type === 'audio') }
}

export async function findSynopsis(directory: string, originalTitle: string): Promise<{ text: string; source: string } | null> {
  for (const name of ['视频信息.txt', '剧集信息.txt', '简介.txt', '剧情简介.txt', originalTitle + '.txt']) {
    try {
      const bytes = await readMaterialFile(path.join(directory, name), 64 * 1024)
      let text: string
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { text = new TextDecoder('gb18030').decode(bytes) }
      const section = text.match(/(?:^|\r?\n)(?:剧情)?简介\s*[：:]\s*([\s\S]+)/)
      if (section?.[1]) text = section[1].split(/\r?\n(?:剧名|标题|集数|时长|类型|制作方)\s*[：:]/)[0] ?? ''
      else if (name === '视频信息.txt' || name === '剧集信息.txt') continue
      text = text.trim()
      if (text) return { text: text.slice(0, 12000), source: name }
    } catch { /* Try the next source filename. */ }
  }
  return null
}

export async function findPosterReference(source: string, output?: string): Promise<string | undefined> {
  for (const directory of output && source !== output ? [source, output] : [source]) {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    const match = entries.filter((entry) => entry.isFile() && /(?:海报|封面|poster|cover)\.(?:png|jpe?g|webp)$/i.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))[0]
    if (match) return path.join(directory, match.name)
  }
  return undefined
}

export function normalizeImage(buffer: Buffer, bound = 1280): Buffer {
  const image = nativeImage.createFromBuffer(buffer)
  if (image.isEmpty()) throw new Error('图片不可解码')
  const { width, height } = image.getSize()
  const ratio = Math.min(1, bound / Math.max(width, height))
  return (ratio === 1 ? image : image.resize({ width: Math.max(1, Math.round(width * ratio)) })).toPNG()
}

export async function mediaDuration(file: string): Promise<number> {
  const { stdout } = await mediaTool('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', file])
  const data = JSON.parse(stdout.toString('utf8')) as { streams?: { codec_type?: string }[]; format?: { duration?: string } }
  const seconds = Number(data.format?.duration)
  if (!data.streams?.some(({ codec_type }) => codec_type === 'video') || !Number.isFinite(seconds) || seconds <= 0 || seconds > 86400) {
    throw new Error('成片缺少可用的视频轨或时长')
  }
  return seconds
}

export async function frameAt(file: string, seconds: number, bound = 960, signal?: AbortSignal): Promise<Buffer> {
  const { stdout } = await mediaTool('ffmpeg', [
    '-nostdin', '-v', 'error', '-threads', '2', '-ss', seconds.toFixed(3), '-i', file,
    '-map', '0:v:0', '-frames:v', '1', '-vf', `scale='min(${bound},iw)':'min(${bound},ih)':force_original_aspect_ratio=decrease`,
    '-c:v', 'png', '-threads', '1', '-f', 'image2pipe', 'pipe:1',
  ], 30_000, { signal })
  if (!stdout.length) throw new Error('无法在所选时间点抽取视频帧')
  return stdout
}

export interface StoryStill { at: number; png: Buffer }
export interface StoryFrame extends StoryStill { begin?: number; end?: number; grid?: StoryStill[] }

function sharpness(png: Buffer): number {
  const image = nativeImage.createFromBuffer(png).resize({ width: 160 })
  const { width, height } = image.getSize()
  const bitmap = image.toBitmap()
  const gray = new Uint8Array(width * height)
  for (let i = 0; i < gray.length; i++) {
    gray[i] = Math.round(0.114 * bitmap[4 * i]! + 0.587 * bitmap[4 * i + 1]! + 0.299 * bitmap[4 * i + 2]!)
  }
  let sum = 0
  let squares = 0
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x
      const edge = gray[i - width]! + gray[i + width]! + gray[i - 1]! + gray[i + 1]! - 4 * gray[i]!
      sum += edge
      squares += edge * edge
    }
  }
  const count = Math.max(1, (width - 2) * (height - 2))
  return squares / count - (sum / count) ** 2
}

export async function storyboardFrames(file: string, duration: number): Promise<StoryFrame[]> {
  let cuts: number[] = []
  if (duration <= 240) {
    const scene = await mediaTool('ffmpeg', [
      '-nostdin', '-v', 'info', '-threads', '2', '-i', file, '-an',
      '-vf', "fps=3,scale=320:-2,select='gt(scene,0.32)',showinfo", '-f', 'null', '-',
    ], 30000).catch(() => undefined)
    cuts = Array.from(scene?.stderr.toString('utf8').matchAll(/pts_time:([0-9.]+)/g) ?? [], (match) => Number(match[1]))
  }
  const midpoint = duration / 2
  const cut = cuts.filter((at) => at >= duration * 0.2 && at <= duration * 0.8)
    .sort((a, b) => Math.abs(a - midpoint) - Math.abs(b - midpoint))[0] ?? midpoint
  const frames: StoryFrame[] = []
  for (const [begin, end] of [[0, cut], [cut, duration]] as const) {
    const still = async (ratio: number, bound: number): Promise<StoryStill> => {
      const at = begin + (end - begin) * ratio
      try {
        return { at, png: await frameAt(file, at, bound) }
      } catch (error) {
        if (duration >= 0.5) throw error
        return { at: 0, png: await frameAt(file, 0, bound) }
      }
    }
    let main = await still(0.5, 720)
    let best = sharpness(main.png)
    for (const ratio of [0.38, 0.44, 0.56, 0.62]) {
      const candidate = await still(ratio, 720)
      const score = sharpness(candidate.png)
      if (score > best) {
        main = candidate
        best = score
      }
    }
    const grid: StoryStill[] = []
    for (const ratio of [0.15, 0.38, 0.62, 0.85]) grid.push(await still(ratio, 384))
    frames.push({ ...main, begin, end, grid })
  }
  return frames
}
