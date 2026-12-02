import { createHash } from 'node:crypto'
import { mkdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { DramaAnalysis } from '../../shared/drama-analysis'
import { reverseTimecode } from '../../shared/reverse-script-cards'
import type { ReverseAssetReference, ReverseSceneCards, ReverseScript, ReverseShotCard, StoryboardWorkflow, WorkflowShot } from '../../shared/storyboard-workflow'
import { probeVideo } from './production-media'
import { writeSourceClip } from './storyboard-local'
import { createVideoProcessor } from './video-processing'

type Range = { startMs: number; endMs: number }
type Catalog = {
  people: ReadonlyMap<string, ReverseAssetReference>
  scenes: ReadonlyMap<string, ReverseAssetReference>
  props: ReadonlyMap<string, ReverseAssetReference>
}
const overlap = (left: Range, right: Range) => Math.min(left.endMs, right.endMs) - Math.max(left.startMs, right.startMs)
const physicalRange = (shot: WorkflowShot) => ({ startMs: Math.round(shot.beginSeconds! * 1000), endMs: Math.round(shot.endSeconds! * 1000) })

export function buildEpisodeReverseCards(value: StoryboardWorkflow, script: ReverseScript, analysis: Pick<DramaAnalysis, 'scenes' | 'people' | 'props'>,
  catalog: Catalog, images: Record<string, { main: string }>): ReverseSceneCards[] {
  const ordered = value.shots.map((shot) => ({ ...physicalRange(shot), shot })).sort((a, b) => a.startMs - b.startMs)
  const byId = new Map(value.shots.map((shot) => [shot.id, shot]))
  const people = new Map(analysis.people.map((person) => [person.id, person]))
  const characters = new Map(value.characters.map((person) => [person.id, person]))
  const timedScenes = analysis.scenes.filter(({ segments }) => segments.length).sort((a, b) => a.startMs - b.startMs)

  function physicalShot(range: Range) {
    let left = 0
    let right = ordered.length
    while (left < right) {
      const index = Math.floor((left + right) / 2)
      if (ordered[index]!.endMs > range.startMs) right = index
      else left = index + 1
    }
    let best: WorkflowShot | undefined
    let duration = 0
    for (let index = left; index < ordered.length && ordered[index]!.startMs < range.endMs; index++) {
      const item = ordered[index]!
      const length = overlap(item, range)
      if (length > duration) { best = item.shot; duration = length }
    }
    return best
  }

  function shotCard(id: string, range: Range, shot: WorkflowShot | undefined, details: Pick<ReverseShotCard, 'people' | 'action' | 'camera' | 'visual' | 'sound' | 'image'>): ReverseShotCard {
    return { id, ...range, shotId: shot?.id, ...details,
      props: analysis.props.flatMap((prop) => prop.segments.some((item) => overlap(item, range) > 0) ? catalog.props.get(prop.id) ?? [] : []),
      dialogue: script.cues.flatMap((cue) => overlap(cue, range) > 0
        ? [{ text: cue.text, kind: cue.kind, evidence: cue.evidence,
            startMs: Math.max(cue.startMs, range.startMs), endMs: Math.min(cue.endMs, range.endMs) }] : []),
    }
  }

  if (value.dramaAnalysis && timedScenes.length) return timedScenes.map((scene, sceneIndex) => ({
    id: scene.id, title: scene.location || scene.title, atmosphere: scene.description, asset: catalog.scenes.get(scene.id),
    shots: [...scene.segments].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs).map((segment, index) => {
      const { startMs, endMs, camera, visual } = segment
      const shot = physicalShot(segment)
      return shotCard(`${sceneIndex}:${segment.id}:${index}`, { startMs, endMs }, shot, {
        people: [...new Set(segment.characterIds)].flatMap((id) => {
          const asset = catalog.people.get(id)
          if (!asset) return []
          const person = people.get(id)
          const observed = segment.appearances?.find(({ personId }) => personId === id)
          const appearance = person?.appearance || observed?.appearance || person?.wardrobe || observed?.description || person?.description
          return [{ ...asset, appearance }]
        }),
        action: segment.description || (shot && shot.dramaEvidence?.segmentIds.length === 1 ? shot.description : '') || '',
        camera: [camera?.angle, camera?.height, camera?.direction, camera?.lens, camera?.scale, camera?.movement].filter(isText),
        visual: [visual?.blur, visual?.color, visual?.style, visual?.lighting].filter(isText),
        sound: segment.audio, image: segment.image ?? (shot && images[shot.id]?.main),
      })
    }),
  }))

  return script.scenes.map((scene) => ({ id: scene.id, title: scene.location || scene.title,
    atmosphere: byId.get(scene.shotIds[0] ?? '')?.scene, asset: catalog.scenes.get(scene.id),
    shots: scene.shotIds.flatMap((id) => {
      const shot = byId.get(id)
      if (!shot) return []
      return [shotCard(id, physicalRange(shot), shot, {
        people: shot.characters.flatMap((id) => {
          const asset = catalog.people.get(id)
          const person = characters.get(id)
          const wardrobe = shot.characterEvidence?.find(({ characterId }) => characterId === id)?.wardrobe || person?.wardrobe
          const appearance = [...new Set([person?.appearance, wardrobe].filter(isText))].join(' · ')
          return asset ? [{ ...asset, appearance }] : []
        }),
        action: shot.description, camera: [shot.angle, shot.scale, shot.camera].filter(isText), visual: [],
        sound: shot.ambience, image: images[id]?.main,
      })]
    }),
  }))
}

function isText(value?: string): value is string { return !!value }

export async function writeReverseCardClips(file: string, root: string, sourceHash: string, cards: ReverseSceneCards[], shouldStop: () => boolean) {
  const processor = createVideoProcessor({ videoDecoding: 'hardware', videoEncoding: 'hardware' }, new AbortController().signal)
  const format = await probeVideo(file)
  await mkdir(path.join(root, 'reverse-clips'), { recursive: true })
  for (const scene of cards) for (const card of scene.shots) {
    if (shouldStop()) return false
    const { id, startMs, endMs } = card
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 || endMs <= startMs) throw new Error('原片镜头的时间范围无效')
    const key = createHash('sha256').update(JSON.stringify([sourceHash, scene.id, id, startMs, endMs])).digest('hex').slice(0, 32)
    const clip = 'reverse-clips/' + key + '.mp4'
    const output = path.join(root, clip)
    const cached = await stat(output).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code !== 'ENOENT') throw cause
    })
    if (!cached?.isFile() || !cached.size) {
      try { await writeSourceClip(file, output, startMs / 1000, endMs / 1000, { processor, format }) }
      catch (cause) {
        throw new Error(`镜头 ${reverseTimecode(startMs)}–${reverseTimecode(endMs)} 切片失败：${cause instanceof Error ? cause.message : String(cause)}`, { cause })
      }
    }
    card.clip = clip
  }
  return true
}
