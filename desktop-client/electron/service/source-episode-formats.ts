import { stat } from 'node:fs/promises'
import { storyboardOriginal, type SourceEpisodeFormat } from '../../shared/storyboard-workflow'
import { getLibraryDrama } from './drama-library-store'
import { resolveStoryboardEpisode } from './media-ipc'
import { probeVideo } from './production-media'

const probes = new Map<string, { fingerprint: string; pending: Promise<SourceEpisodeFormat> }>()

const commonAspects = [[16, 9], [9, 16], [4, 3], [3, 4], [3, 2], [2, 3], [1, 1], [21, 9], [9, 21], [2, 1], [1, 2]] as const

function readableAspectRatio(width: number, height: number) {
  const ratio = width / height
  // Cropped edges and sample aspect ratios can introduce small deviations from a standard frame.
  const standard = commonAspects.find(([w, h]) => Math.abs(ratio / (w / h) - 1) <= 0.005)
  if (standard) return standard.join(':')
  return ratio >= 1 ? `${Number(ratio.toFixed(2))}:1` : `1:${Number((1 / ratio).toFixed(2))}`
}

async function episodeFormat(dramaId: string, episode: string): Promise<SourceEpisodeFormat> {
  const file = await resolveStoryboardEpisode({ dramaId, episode, outputId: storyboardOriginal })
  const { size, mtimeMs, ctimeMs, ino } = await stat(file)
  const fingerprint = `${size}:${mtimeMs}:${ctimeMs}:${ino}`
  const cached = probes.get(file)
  if (cached?.fingerprint === fingerprint) return cached.pending
  const pending = probeVideo(file).then(({ width, height, displayAspect, seconds, averageFps, codec }) => ({
    episode, width, height, ratio: readableAspectRatio(...(displayAspect ?? [width, height] as const)), fps: averageFps, seconds, codec,
  }))
  probes.set(file, { fingerprint, pending })
  if (probes.size > 512) probes.delete(probes.keys().next().value!)
  try { return await pending }
  catch (cause) {
    if (probes.get(file)?.pending === pending) probes.delete(file)
    throw cause
  }
}

export async function sourceEpisodeFormats(dramaId: string): Promise<SourceEpisodeFormat[]> {
  const drama = typeof dramaId === 'string' ? getLibraryDrama(dramaId)?.drama : undefined
  if (!drama?.available) throw new Error('找不到可制作的剧目')
  const episodes = drama.episodes.filter(({ bytes }) => !!bytes)
  const formats: SourceEpisodeFormat[] = []
  for (let start = 0; start < episodes.length; start += 4) {
    const results = await Promise.allSettled(episodes.slice(start, start + 4).map(({ name }) => episodeFormat(dramaId, name)))
    formats.push(...results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []))
  }
  return formats
}
