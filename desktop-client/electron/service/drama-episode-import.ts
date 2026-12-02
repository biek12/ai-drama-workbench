import { createHash } from 'node:crypto'
import path from 'node:path'
import type { DramaAnalysis, DramaAnalysisMode, DramaAnalysisSegment } from '../../shared/drama-analysis'
import { assetKinds, assetRoleKey, type AssetOriginalReference, type AssetPersonProfile } from '../../shared/personal-assets'
import { canvasMentionIds, canvasMentionToken, newCanvasShot, type CanvasAsset, type CanvasProject } from '../../shared/storyboard-canvas'
import type { StoryboardWorkflow } from '../../shared/storyboard-workflow'
import { reverseShotFields } from '../../shared/reverse-script-cards'
import { dramaCharacterId } from './drama-analysis'
import { buildEpisodeReverseCards } from './reverse-shot-cards'
import { saveCanvasSources, type StoredSourceAsset } from './storyboard-source-assets'

const stableId = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)
const limited = (value: string, size: number) => value.slice(0, size)
type SourceImage = AssetOriginalReference & { file: string }

function personEvidence(analysis: EpisodeEvidence, segments: DramaAnalysisSegment[], id: string) {
  const appearances: AssetPersonProfile['appearances'] = []
  const frames: SourceImage[] = []
  for (const { appearances: details, characterIds, image, startMs, endMs } of segments) {
    if (!characterIds.includes(id)) continue
    for (const { personId, ...values } of details ?? []) {
      if (personId === id) appearances.push({ ...values, startMs, endMs })
    }
    if (image && frames.length < 4) {
      const frame: SourceImage = { file: image, kind: 'frame', startMs, endMs }
      if (characterIds.length === 1) frames.unshift(frame)
      else frames.push(frame)
    }
  }
  const voices = new Map<string, AssetPersonProfile['voices'][number]>()
  for (const line of analysis.dialogue) {
    if (line.speakerId !== id || !(line.voice || line.emotion || line.delivery)) continue
    const detail = { description: line.voice, emotion: line.emotion, delivery: line.delivery }
    voices.set(JSON.stringify(detail), detail)
  }
  return { appearances, voices: [...voices.values()], frames }
}

type EpisodeEvidence = Omit<DramaAnalysis, 'provider'> & { provider: DramaAnalysisMode }

function frameEvidence(value: StoryboardWorkflow, shotImages: Record<string, { main: string }>): EpisodeEvidence {
  const shots = new Map(value.shots.map((shot) => [shot.id, shot]))
  const scenes = value.reverseScript?.scenes.flatMap((scene) => {
    const segments = scene.shotIds.flatMap((id): DramaAnalysisSegment[] => {
      const shot = shots.get(id)
      return shot ? [{ id, startMs: Math.round(shot.beginSeconds! * 1000), endMs: Math.round(shot.endSeconds! * 1000),
        characterIds: shot.characters, description: shot.description, image: shotImages[id]?.main }] : []
    })
    if (!segments.length) return []
    return [{ id: scene.id, title: scene.title, location: scene.location, description: shots.get(segments[0]!.id)?.scene,
      startMs: segments[0]!.startMs, endMs: segments.at(-1)!.endMs, images: [], segments }]
  }) ?? []
  const taskId = stableId(...value.shots.map(({ id, description }) => id + ':' + description))
  return { provider: 'frames', taskId, scenes, props: [], warnings: [], dialogue: [], videos: [],
    people: value.characters.map(({ id, name, appearance, wardrobe }) => ({ id, name, appearance, wardrobe, images: [] })) }
}

function episodeProps(value: StoryboardWorkflow, analysis: EpisodeEvidence) {
  const props = new Map(analysis.props.map((item) => [item.id, { ...item, segments: [...item.segments] }]))
  const knownNames = new Map<string, string | null>()
  for (const item of analysis.props) {
    const key = assetRoleKey(item.name)
    knownNames.set(key, knownNames.has(key) ? null : item.id)
  }
  for (const shot of value.shots) for (const { name, description } of shot.observedProps ?? []) {
    const key = assetRoleKey(name)
    const id = knownNames.get(key) ?? 'observed:' + key
    const prop = props.get(id) ?? { id, name, description: description || name, segments: [] }
    prop.segments.push({ startMs: Math.round(shot.beginSeconds! * 1000), endMs: Math.round(shot.endSeconds! * 1000) })
    props.set(id, prop)
  }
  return [...props.values()]
}

/** Build the episode canvas and its references without changing the personal asset library. */
export function importDramaEpisode(value: StoryboardWorkflow, license: string, dramaTitle: string, shotImages: Record<string, { main: string }>) {
  const analysis: EpisodeEvidence = value.dramaAnalysis ?? frameEvidence(value, shotImages)
  const observedProps = episodeProps(value, analysis)
  const segments = analysis.scenes.flatMap((scene) => scene.segments)
  const sources: StoredSourceAsset[] = []
  const analysisSource = { episode: value.episode, provider: analysis.provider }
  const personIds = new Map<string, string>()
  const sceneIds = new Map<string, string>()
  const propIds = new Map<string, string>()
  for (const person of analysis.people) {
    const { id: providerId, name, images, faces, ...details } = person
    const id = stableId(value.id, analysis.provider, 'person', providerId)
    const { appearances, voices, frames } = personEvidence(analysis, segments, providerId)
    const faceTimes = new Map(faces?.map((face) => [face.image, face]))
    const faceImages = images.map((file): SourceImage => ({ file, kind: 'face',
      startMs: faceTimes.get(file)?.startMs, endMs: faceTimes.get(file)?.endMs }))
    const references = faceImages.length ? faceImages : frames
    const roleName = limited(name, 80)
    sources.push({ id, kind: 'person', name: roleName, analysisSource,
      description: limited([details.appearance, details.wardrobe, details.description, ...(!details.appearance && !details.description
        ? voices.map(({ description }) => description).filter(Boolean).slice(0, 2) : [])].filter(Boolean).join('\n'), 2000),
      profile: { ...details, appearances, voices }, originalReferences: references })
    personIds.set(providerId, id)
  }
  for (const [index, scene] of analysis.scenes.entries()) {
    const id = stableId(value.id, analysis.provider, 'scene', scene.id)
    const name = limited(scene.location || scene.title || `第 ${index + 1} 场`, 80)
    const frameTimes = new Map(scene.segments.map(({ image, startMs, endMs }) => [image, { startMs, endMs }]))
    const images = scene.images.length ? scene.images : [...frameTimes.keys()].filter((file): file is string => !!file)
    const references = images.slice(0, 4).map((file): SourceImage => ({ file, kind: 'frame', ...frameTimes.get(file) }))
    sources.push({ id, kind: 'scene', name, description: limited([scene.description, scene.plot].filter(Boolean).join('\n'), 2000),
      analysisSource, originalReferences: references })
    sceneIds.set(scene.id, id)
  }
  for (const prop of observedProps) {
    const id = stableId(value.id, analysis.provider, 'prop', prop.id)
    sources.push({ id, kind: 'prop', name: limited(prop.name, 80), description: limited(prop.description, 2000),
      analysisSource, originalReferences: segments.flatMap(({ image, startMs, endMs }): SourceImage[] => image && prop.segments.some((span) => span.startMs < endMs && span.endMs > startMs)
        ? [{ file: image, kind: 'frame', startMs, endMs }] : []).slice(0, 4) })
    propIds.set(prop.id, id)
  }
  const canvasId = stableId(value.id, analysis.provider, analysis.taskId, ...value.shots.map(({ id }) => id))
  const counts = new Map<string, number>()
  for (const source of sources) counts.set(source.name, (counts.get(source.name) ?? 0) + 1)
  const usedNames = new Set<string>()
  const catalog = sources.map(({ id, name, kind, profile }): CanvasAsset => {
    const sourceName = name.replace(/[{}]/g, '').trim() || assetKinds[kind].label
    const prefix = counts.get(name) === 1 ? sourceName : sourceName + '（' + assetKinds[kind].label + '）'
    let mention = prefix
    for (let suffix = 2; usedNames.has(mention); suffix++) mention = prefix + suffix
    usedNames.add(mention)
    return { id, name, kind, mention, aliases: profile?.aliases }
  })
  const byId = new Map(catalog.map((asset) => [asset.id, asset]))
  const references = (ids: Map<string, string>) => new Map([...ids].map(([key, id]) => [key, byId.get(id)!]))
  const cards = buildEpisodeReverseCards(value, value.reverseScript!, { ...analysis, props: observedProps },
    { people: references(personIds), scenes: references(sceneIds), props: references(propIds) }, shotImages)
  const cardFields = new Map(cards.flatMap((scene) => scene.shots.map((shot) => [
    `${shot.shotId}:${shot.startMs}:${shot.endMs}`, reverseShotFields(scene, shot, (asset) => canvasMentionToken(asset.mention)),
  ] as const)))
  const provider = value.dramaAnalysis?.provider
  const personByWorkflowId = new Map(analysis.people.map(({ id }) => [provider ? dramaCharacterId(value.id, provider, id) : id, id]))
  const sceneByShot = new Map(value.reverseScript?.scenes.flatMap((scene) => scene.shotIds.map((id) => [id, scene.id] as const)))
  const cues = new Map<string, NonNullable<StoryboardWorkflow['reverseScript']>['cues']>()
  for (const line of value.reverseScript?.cues ?? []) {
    const lines = cues.get(line.primaryShotId) ?? []
    lines.push(line)
    cues.set(line.primaryShotId, lines)
  }
  const scenes = new Map(analysis.scenes.map((scene) => [scene.id, scene]))
  const shots = value.shots.map((shot, index) => {
    const startMs = Math.round(shot.beginSeconds! * 1000)
    const endMs = Math.round(shot.endSeconds! * 1000)
    const sceneKey = shot.dramaEvidence?.sceneId ?? sceneByShot.get(shot.id)
    const scene = sceneKey ? scenes.get(sceneKey) : undefined
    const sceneAsset = sceneKey ? byId.get(sceneIds.get(sceneKey) ?? '') : undefined
    const lines = cues.get(shot.id) ?? []
    const characterIds = new Set(shot.characters.flatMap((id) => personByWorkflowId.get(id) ?? []))
    const roles = [...characterIds].flatMap((id) => byId.get(personIds.get(id) ?? '') ?? [])
    const props = observedProps.flatMap((prop) => prop.segments.some((span) => span.startMs < endMs && span.endMs > startMs)
      ? byId.get(propIds.get(prop.id) ?? '') ?? [] : [])
    const fields = cardFields.get(`${shot.id}:${startMs}:${endMs}`) ?? [
      roles.length && '出场人物：' + roles.map(({ mention }) => canvasMentionToken(mention)).join('、'),
      sceneAsset && '场景氛围：' + [canvasMentionToken(sceneAsset.mention), scene?.description].filter(Boolean).join(' · '),
      '动作：' + shot.description, shot.ambience && '声音：' + shot.ambience,
      props.length && '道具：' + props.map(({ mention }) => canvasMentionToken(mention)).join('、'),
    ]
    const prompt = limited(fields.filter(Boolean).join('\n'), 16000)
    const dialogue = limited(lines.map(({ text, evidence }) => {
      const speaker = evidence?.speakerId ? byId.get(personIds.get(evidence.speakerId) ?? '') : undefined
      const name = speaker ? canvasMentionToken(speaker.mention) : evidence?.speaker
      return (name ? name + (evidence?.delivery === 'inner_monologue' ? '（内心独白）' : '') + '：' : '') + text
    }).join('\n'), 4000)
    return { ...newCanvasShot(shot.id, limited(sceneAsset ? sceneAsset.name + ' · 第 ' + (index + 1) + ' 镜' : '第 ' + (index + 1) + ' 镜', 80),
      limited(shot.description, 4000)), prompt, dialogue, subtitle: limited(lines.map(({ text }) => text).join('\n'), 4000),
      roles: [...new Set(roles.map(({ name }) => name))], mentions: canvasMentionIds(prompt + '\n' + dialogue, catalog),
      duration: (endMs - startMs) / 1000, source: { startMs, endMs, image: shot.dramaEvidence?.image ?? shotImages[shot.id]?.main, clip: shot.sourceClip } }
  })
  const project: CanvasProject = { id: canvasId, title: limited(dramaTitle + ' · ' + path.parse(value.episode).name, 80),
    template: null, archived: false, revision: 0, updatedAt: new Date().toISOString(), shots, assets: catalog,
    source: { workflowId: value.id, dramaId: value.dramaId, episode: value.episode, provider: analysis.provider } }
  saveCanvasSources(license, project, sources)
  return { summary: { canvasId, sourceCatalog: true }, cards }
}
