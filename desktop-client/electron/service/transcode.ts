import { lstat, link, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Preferences } from '../../shared/settings'
import { decodeVideo, fileDigest, probeVideo } from './production-media'
import type { VideoProcessor } from './video-processing'

export type SourceVideo = Awaited<ReturnType<typeof probeVideo>> & Awaited<ReturnType<typeof fileDigest>> & {
  file: string
  name: string
  captions?: string
  captionSource?: string
}

export interface SourceSpan { source: SourceVideo; start: number; length: number }

// All planning positions are integer microseconds, including ranges crossing source files.
export function planTranscode(sources: SourceVideo[], episodeSeconds: number): SourceSpan[][] {
  const lengths = sources.map(({ seconds }) => Math.max(1, Math.round(seconds * 1_000_000)))
  const total = lengths.reduce((sum, length) => sum + length, 0)
  const limit = episodeSeconds * 1_000_000
  const endings = Array.from({ length: Math.ceil(total / limit) }, (_, i) => Math.min((i + 1) * limit, total))
  const penultimate = endings.at(-2)
  if (penultimate !== undefined && total - penultimate < Math.min(10_000_000, limit / 2)) {
    endings[endings.length - 2] = Math.floor(((endings.at(-3) ?? 0) + total) / 2)
  }
  let cursor = 0
  let index = 0
  let offset = 0
  return endings.map((end) => {
    const spans: SourceSpan[] = []
    while (cursor < end) {
      const length = Math.min(lengths[index]! - offset, end - cursor)
      spans.push({ source: sources[index]!, start: offset, length })
      offset += length
      cursor += length
      if (offset === lengths[index]) {
        index++
        offset = 0
      }
    }
    return spans
  })
}

const seconds = (micros: number) => (micros / 1_000_000).toFixed(6)

async function checkSource(source: SourceVideo) {
  const current = await lstat(source.file)
  if (!current.isFile() || current.size !== source.bytes || current.ino !== source.ino || current.mtimeMs !== source.mtimeMs) {
    throw new Error(`${source.name} 在扫描后发生变化`)
  }
}

export async function transcodeEpisode(spans: SourceSpan[], directory: string, filename: string, staging: string,
  title: string, dimensions: [number, number], options: Pick<Preferences, 'burnTitle' | 'aiNotice'>, signal: AbortSignal,
  video: VideoProcessor) {
  const [width, height] = dimensions
  const output = path.join(directory, filename)
  const temp = path.join(staging, 'output.mp4')
  const withAudio = spans.some(({ source }) => source.audio)
  const filters: string[] = []
  const duration = spans.reduce((sum, span) => sum + span.length, 0)
  for (const [i, { source, length }] of spans.entries()) {
    await checkSource(source)
    const lengthSeconds = seconds(length)
    filters.push(`[${i}:V:0]setpts=PTS-STARTPTS,scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,tpad=stop_mode=clone:stop_duration=0.1,fps=30,trim=duration=${lengthSeconds},format=yuv420p[v${i}]`)
    if (withAudio) {
      const audio = source.audio ? `[${i}:a:0]aresample=44100,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,apad` : 'anullsrc=r=44100:cl=stereo'
      filters.push(`${audio},atrim=duration=${lengthSeconds}[a${i}]`)
    }
  }
  const inputs = spans.map((_, i) => `[v${i}]${withAudio ? `[a${i}]` : ''}`).join('')
  filters.push(`${inputs}concat=n=${spans.length}:v=1:a=${Number(withAudio)}[joined]${withAudio ? '[audio]' : ''}`)
  const overlays: string[] = []
  for (const [enabled, label, content, position] of [
    [options.burnTitle, 'title', title, 'h*0.06'], [options.aiNotice, 'notice', 'AI 制作', 'h*0.90'],
  ] as const) {
    if (!enabled) continue
    if (process.platform !== 'win32') throw new Error('当前平台缺少用于烧录中文的字体配置')
    await writeFile(path.join(staging, `${label}.txt`), content, 'utf8')
    overlays.push(`drawtext=fontfile=font.ttc:textfile=${label}.txt:expansion=none:fontcolor=white:borderw=2:fontsize=h/36:x=(w-tw)/2:y=${position}`)
  }
  if (overlays.length) filters.push(`[joined]${overlays.join(',')}[video]`)
  try {
    const { notes } = await video.render((input, encoding) => [
      '-nostdin', '-v', 'error', '-xerror', '-filter_complex_threads', '2',
      ...spans.flatMap(({ source, start, length }) => [...input(source.file), '-threads', '2', '-ss', seconds(start), '-t', seconds(length), '-i', source.file]),
      '-filter_complex', filters.join(';'), '-map', overlays.length ? '[video]' : '[joined]',
      ...(withAudio ? ['-map', '[audio]', '-c:a', 'aac', '-b:a', '160k'] : []),
      ...encoding, '-fps_mode', 'cfr', '-t', seconds(duration), '-movflags', '+faststart',
    ], { width, height, fps: 30, crf: 20, sources: spans.map(({ source }) => source.file),
      output: temp, timeout: 30 * 60_000, cwd: staging, signal }, async () => {
      const encoded = await probeVideo(temp, signal)
      if (encoded.codec !== 'h264' || encoded.width !== width || encoded.height !== height || encoded.audio !== withAudio ||
          Math.abs(encoded.seconds - duration / 1_000_000) > 0.15) throw new Error('成片时长、尺寸、编码或音轨校验失败')
      await decodeVideo(temp, true, signal)
    })
    const artifact = await fileDigest(temp, signal)
    await Promise.all(spans.map(({ source }) => checkSource(source)))
    signal.throwIfAborted()
    try {
      await link(temp, output)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (!['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP'].includes(code ?? '')) throw error
      const exists = await lstat(output).catch((cause: NodeJS.ErrnoException) => { if (cause.code !== 'ENOENT') throw cause })
      if (exists) throw new Error('目标成片已存在', { cause: error })
      await rename(temp, output)
    }
    return { ...artifact, output, notes }
  } finally {
    await unlink(temp).catch(() => undefined)
  }
}
