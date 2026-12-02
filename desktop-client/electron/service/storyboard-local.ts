import { rename, rm } from 'node:fs/promises'
import { minimumShotMs } from '../../shared/storyboard-workflow'
import { mediaTool, probeVideo } from './production-media'
import type { VideoProcessor } from './video-processing'

export function physicalCutIntervals(durationMs: number, cuts: number[], strict = false, minimumMs = minimumShotMs): [number, number][] {
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) throw new Error('视频时长无效')
  if (!Array.isArray(cuts) || cuts.length > 6000) throw new Error('切点数量超出上限')
  const edges = [0]
  for (const cut of strict ? cuts : [...cuts].sort((a, b) => a - b)) {
    if (!Number.isSafeInteger(cut) || cut - edges.at(-1)! < minimumMs || durationMs - cut < minimumMs) {
      if (strict) throw new Error(`切点必须依次递增，每个片段至少 ${minimumMs} 毫秒`)
      continue
    }
    edges.push(cut)
  }
  edges.push(durationMs)
  return edges.slice(1).map((end, index) => [edges[index]! / 1000, end / 1000])
}

export async function detectShotCuts(file: string): Promise<number[]> {
  const { stderr } = await mediaTool('ffmpeg', ['-nostdin', '-nostats', '-v', 'info', '-xerror', '-threads', '2', '-i', file,
    '-map', '0:V:0', '-an', '-vf', "setpts=PTS-STARTPTS,scale=320:-2,select='gt(scene,0.32)',showinfo", '-f', 'null', '-'], 300000)
  return Array.from(stderr.toString().matchAll(/pts_time:([\d.e+-]+)/g), ([, seconds]) => Math.round(Number(seconds) * 1000))
}

export async function writeSourceClip(file: string, destination: string, begin: number, end: number, gpu?: { processor: VideoProcessor; format: Awaited<ReturnType<typeof probeVideo>> }) {
  const pending = destination + '.pending.mp4'
  try {
    const args = (input: string[], encoding: string[]) => ['-nostdin', '-v', 'error', '-xerror',
      '-ss', Math.max(0, begin - 0.0005).toFixed(6), ...input, '-i', file,
      '-t', (end - begin).toFixed(6), '-map', '0:V:0', '-map', '0:a:0?', ...encoding,
      // VFR sources can contain frames closer together than the average frame period.
      '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-fps_mode', 'passthrough', '-enc_time_base:v', 'demux',
      '-c:a', 'aac', '-movflags', '+faststart']
    if (gpu) {
      await rm(pending, { force: true })
      const { width, height, fps } = gpu.format
      await gpu.processor.render((input, encoding) => args(input(file), encoding),
        { sources: [file], output: pending, timeout: 300_000, signal: new AbortController().signal,
          requireHardwareEncoding: true, width, height, fps, crf: 18 }, () => probeVideo(pending))
    } else {
      await mediaTool('ffmpeg', [...args([], ['-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p']), '-y', pending], 300_000)
      await probeVideo(pending)
    }
    await rename(pending, destination)
  } finally {
    await rm(pending, { force: true }).catch(() => undefined)
  }
}

/** 保留真实切点；长镜头拆成可生成的片段，避免把整集强行分成两镜。 */
export function shotIntervals(duration: number, cuts: number[], maximum = 12): [number, number][] {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('视频时长无效')
  const edges = [0]
  for (const cut of [...cuts].sort((a, b) => a - b)) {
    if (Number.isFinite(cut) && cut - edges.at(-1)! >= 0.4 && duration - cut >= 0.4) edges.push(cut)
  }
  edges.push(duration)
  return edges.slice(1).flatMap((end, index) => {
    const begin = edges[index]!
    const count = Math.ceil((end - begin) / maximum)
    return Array.from({ length: count }, (_, part): [number, number] => [
      begin + (end - begin) * part / count, begin + (end - begin) * (part + 1) / count,
    ])
  })
}

const grams = (text: string) => {
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return new Set(Array.from({ length: Math.max(0, normalized.length - 1) }, (_, i) => normalized.slice(i, i + 2)))
}
export function indexNovel(passages: { text: string; source: string }[]) {
  const index = new Map<string, number[]>()
  const sizes = passages.map(({ text }, position) => {
    const terms = grams(text)
    for (const term of terms) {
      const matches = index.get(term) ?? []
      matches.push(position)
      index.set(term, matches)
    }
    return terms.size
  })
  return (query: string) => {
    const terms = grams(query)
    if (terms.size < 4) return undefined
    const common = new Map<number, number>()
    for (const term of terms) {
      for (const position of index.get(term) ?? []) common.set(position, (common.get(position) ?? 0) + 1)
    }
    let best = { position: -1, similarity: 0 }
    for (const [position, count] of common) {
      const similarity = Math.round(200 * count / (terms.size + sizes[position]!))
      if (similarity > best.similarity) best = { position, similarity }
    }
    return best.similarity >= 20 ? { ...passages[best.position]!, similarity: best.similarity } : undefined
  }
}
