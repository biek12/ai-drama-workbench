import { createHash } from 'node:crypto'
import type { DramaAnalysis, DramaAnalysisDialogue, DramaAnalysisPerson, DramaAnalysisProvider, DramaAnalysisScene, DramaAnalysisSegment } from '../../shared/drama-analysis'
import type { StoryboardWorkflow, TimedDialogue, WorkflowShot } from '../../shared/storyboard-workflow'

const obj = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const str = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined
const label = (value: unknown) => str(value) ?? (typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : undefined)
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
const columns = (value: unknown) => list(value).map(str).filter((item): item is string => !!item)

function span(start: unknown, end: unknown, factor = 1) {
  const a = number(start)
  const b = number(end)
  if (a === undefined || b === undefined) return
  const startMs = Math.round(a * factor)
  const endMs = Math.round(b * factor)
  if (Number.isSafeInteger(endMs) && endMs > startMs) return { startMs, endMs }
}

function timecode(value: unknown) {
  const match = str(value)?.match(/^(\d{2,}):([0-5]\d):([0-5]\d)[.,](\d{3})$/)
  if (!match) return
  const [, hours, minutes, seconds, ms] = match
  return (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000 + Number(ms)
}

const imageName = /\.(?:jpe?g|png|webp)$/i

function imagesIn(files: Map<string, string>, directory: string) {
  return [...files].filter(([key]) => key.startsWith(directory + '/') && imageName.test(key)).map(([, file]) => file)
}

function imageAt(files: Map<string, string>, value: unknown) {
  const name = str(value)?.replace(/^\.\//, '')
  return name && imageName.test(name) ? files.get(name) : undefined
}

function volcPeople(raw: Record<string, unknown>, files: Map<string, string>) {
  const people = new Map<string, DramaAnalysisPerson>()
  function register(value: unknown, level: NonNullable<DramaAnalysisPerson['presence']>[number]) {
    const item = obj(value)
    const id = label(item.Id)
    const name = str(item.Name)
    if (!id || !name) return
    const person = people.get(id) ?? { id, name, images: [], names: [], faces: [], presence: [] }
    if (!person.presence!.includes(level)) person.presence!.push(level)
    person.description ??= str(item.Desc)
    person.appearance ??= str(item.Looks)
    person.gender ??= str(item.Gender)
    person.age ??= str(item.Age)
    person.actor ??= str(item.RealName)
    if (level === 'episode') {
      person.position ??= str(item.Position)
      person.expression ??= str(item.Expression)
      person.microExpression ??= str(item.MicroExpression)
      person.action ??= str(item.Action)
    }
    const names = list(item.Names).flatMap((entry) => {
      const alias = str(entry) ?? str(obj(entry).Name)
      return alias ? [{ name: alias, type: str(obj(entry).Type), language: str(obj(entry).Language) }] : []
    })
    if (name !== person.name) names.push({ name, type: undefined, language: undefined })
    for (const entry of names) {
      if (!person.names!.some((saved) => saved.name === entry.name && saved.type === entry.type && saved.language === entry.language)) person.names!.push(entry)
    }
    for (const face of list(item.Faces).map(obj)) {
      const image = imageAt(files, face.FacePath)
      if (image && !person.faces!.some((saved) => saved.image === image)) person.faces!.push({ image,
        startMs: number(face.StartInVideoMillis), endMs: number(face.EndInVideoMillis) })
    }
    people.set(id, person)
  }
  for (const item of list(raw.People)) register(item, 'episode')
  for (const scene of list(raw.Scenes).map(obj)) {
    for (const item of list(scene.People)) register(item, 'scene')
    for (const shot of list(scene.Segments).map(obj)) for (const item of list(shot.People)) register(item, 'segment')
  }
  const names = new Map<string, Set<string>>()
  const nameKey = (name: string) => name.normalize('NFKC').toLowerCase()
  for (const person of people.values()) {
    const tags = [...new Set([person.name, ...person.names!.map(({ name }) => name)])]
    person.aliases = tags.filter((tag) => tag !== person.name)
    person.images = [...new Set([...person.faces!.map(({ image }) => image),
      ...(!person.faces!.length ? [person.name, person.id, ...person.aliases].flatMap((tag) => imagesIn(files, 'faces/' + tag)) : [])])]
    for (const tag of tags) {
      const ids = names.get(nameKey(tag)) ?? new Set<string>()
      ids.add(person.id)
      names.set(nameKey(tag), ids)
    }
  }
  function speakerId(id: string | undefined, name: string | undefined) {
    if (id && people.has(id)) return id
    if (!name) return
    const matches = names.get(nameKey(name))
    if (matches?.size === 1) return matches.values().next().value
    const key = id || 'voice:' + nameKey(name)
    register({ Id: key, Name: name }, 'voice')
    return key
  }
  return { people, speakerId }
}

/** Source roles are scoped to the episode because vendor IDs restart in every result. */
export const dramaCharacterId = (workflowId: string, provider: DramaAnalysisProvider, personId: string) =>
  createHash('sha256').update(JSON.stringify([workflowId, provider, personId])).digest('hex').slice(0, 24)

function volcResult(raw: Record<string, unknown>, receipt: Record<string, unknown>, files: Map<string, string>): DramaAnalysis {
  const details = obj(receipt.result)
  const warnings = list(details.script_warnings).flatMap((value) => {
    const { code, scope, field, message } = obj(value)
    return str(message) ? [{ code: str(code), scope: str(scope), field: str(field), message: str(message)! }] : []
  })
  const videos = list(raw.Videos).map((value) => {
    const item = obj(value)
    const audio = (name: unknown) => {
      const file = str(name)
      if (!file) return
      const matches = [...files].filter(([key]) => key === file || key.endsWith('/' + file))
      if (matches.length === 1) return matches[0]![1]
    }
    return { id: str(item.Vid), index: number(item.Index), width: number(item.Width), height: number(item.Height),
      durationMs: number(item.DurationInMillis), plot: str(item.Plot), size: number(item.Size), storeUri: str(item.StoreUri),
      speechFile: str(item.SpeechAudioFile), backgroundFile: str(item.BackgroundAudioFile),
      speech: audio(item.SpeechAudioFile), background: audio(item.BackgroundAudioFile) }
  })
  if (videos.length > 1) throw new Error('剧情解析结果包含多路源视频，无法与当前单集切镜准确对齐')
  const { people, speakerId } = volcPeople(raw, files)
  const props = new Map<string, DramaAnalysis['props'][number]>()
  function includeProps(items: unknown, fallback?: { startMs: number; endMs: number }) {
    for (const value of list(items)) {
      const item = obj(value)
      const name = str(item.Name)
      if (!name) continue
      const id = label(item.Id) ?? name.normalize('NFKC').toLowerCase()
      const description = str(item.Desc)
      const range = span(item.StartInVideoMillis, item.EndInVideoMillis) ?? span(item.StartInVideo, item.EndInVideo) ??
        span(item.Start, item.End) ?? fallback
      const prop = props.get(id) ?? { id, name, description: name, segments: [] }
      if (description && prop.description === name) prop.description = description
      if (range && !prop.segments.some(({ startMs, endMs }) => startMs === range.startMs && endMs === range.endMs)) prop.segments.push(range)
      props.set(id, prop)
    }
  }
  includeProps(raw.Props)
  const scenes: DramaAnalysisScene[] = list(raw.Scenes).flatMap((value, index) => {
    const item = obj(value)
    const id = label(item.Id) ?? String(index)
    const segments: DramaAnalysisSegment[] = list(item.Segments).flatMap((rawSegment, segmentIndex) => {
      const segment = obj(rawSegment)
      const range = span(segment.StartInVideo, segment.EndInVideo) ?? span(segment.Start, segment.End)
      if (!range || (videos[0]?.id && str(segment.Vid) && segment.Vid !== videos[0].id)) return []
      includeProps(segment.Props, range)
      const camera = obj(segment.Camera)
      const visual = obj(segment.Visual)
      const description = str(segment.Plot)
      const appearances = list(segment.People).flatMap((entry) => {
        const person = obj(entry)
        const personId = label(person.Id) ?? label(entry)
        if (!personId || !people.has(personId)) return []
        return [{ personId, description: str(person.Desc), appearance: str(person.Looks), position: str(person.Position),
          expression: str(person.Expression), microExpression: str(person.MicroExpression), action: str(person.Action),
          speaking: typeof person.Speaking === 'boolean' ? person.Speaking : undefined, speakingRate: label(person.SpeakingRate),
          anthropomorphized: typeof person.IsAnthropomorphized === 'boolean' ? person.IsAnthropomorphized : undefined }]
      })
      const characterIds = Object.hasOwn(segment, 'People') ? [...new Set(appearances.map(({ personId }) => personId))]
        : [...people.values()].filter((person) => [person.name, ...(person.aliases ?? [])].some((name) =>
            name.length >= 2 && description?.includes(name))).map(({ id }) => id)
      return [{ id: label(segment.Id) ?? String(segmentIndex), ...range, description, audio: str(segment.AudioDesc), characterIds, appearances,
        image: imageAt(files, segment.FramePath),
        source: { videoId: str(segment.Vid), globalStartMs: number(segment.Start), globalEndMs: number(segment.End) },
        camera: { angle: str(camera.Angle), height: str(camera.Height), direction: str(camera.Direction),
          lens: str(camera.LensFocalLength), scale: str(camera.ShotSize), movement: str(camera.Movement) },
        visual: { blur: str(visual.BackgroundBlur), color: str(visual.ColorTone), style: str(visual.Style), lighting: str(visual.Lighting) } }]
    })
    const range = span(item.StartTime, item.EndTime) ?? (segments.length
      ? { startMs: Math.min(...segments.map(({ startMs }) => startMs)), endMs: Math.max(...segments.map(({ endMs }) => endMs)) } : undefined)
    if (!range) return []
    includeProps(item.Props, range)
    const segmentImages = segments.map(({ image }) => image).filter((image): image is string => !!image)
    const images = [...new Set(segmentImages.length ? segmentImages :
      [id, id.padStart(3, '0')].flatMap((tag) => imagesIn(files, 'scene_frames/' + tag)))]
    return [{ id, ...range, title: str(item.Title), location: str(item.Location), description: str(item.Desc), plot: str(item.Plot), segments, images,
      source: { firstSegment: number(item.Start), lastSegment: number(item.End) } }]
  })
  const dialogue: DramaAnalysisDialogue[] = list(raw.Dialogues).flatMap((value, index) => {
    const item = obj(value)
    if (number(item.VideoIndex) !== undefined && item.VideoIndex !== (videos[0]?.index ?? 0)) return []
    if (videos[0]?.id && str(item.Vid) && item.Vid !== videos[0].id) return []
    const range = span(item.StartInVideoMillis, item.EndInVideoMillis) ?? span(timecode(item.StartInVideo), timecode(item.EndInVideo)) ??
      span(item.StartInMillis, item.EndInMillis) ?? span(timecode(item.Start), timecode(item.End))
    const text = str(item.Content)
    if (!range || !text) return []
    return [{ id: label(item.Id) ?? String(index), ...range, text, speaker: str(item.People), speakerId: speakerId(label(item.PeopleId), str(item.People)),
      delivery: str(item.DialoguesType),
      emotion: str(item.Emotion), emotionId: str(item.EmotionId), voice: str(item.VoiceDesc), secondary: str(item.Second),
      toneOnly: typeof item.HasOnlyToneWords === 'boolean' || item.HasOnlyToneWords === null ? item.HasOnlyToneWords : undefined,
      source: { videoId: str(item.Vid), videoIndex: number(item.VideoIndex), firstSegment: number(item.SegStart), lastSegment: number(item.SegEnd),
        startTimecode: str(item.Start), endTimecode: str(item.End), videoStartTimecode: str(item.StartInVideo), videoEndTimecode: str(item.EndInVideo),
        globalStartMs: number(item.StartInMillis), globalEndMs: number(item.EndInMillis) } }]
  })
  return { provider: 'volc', taskId: str(receipt.task_id) ?? '',
    receipt: { requestId: str(receipt.request_id), scriptTaskId: str(details.drama_script_task_id), durationSeconds: number(details.duration),
      createdAt: number(receipt.created_at), finishedAt: number(receipt.finished_at), expiresAt: number(receipt.expires_at) },
    plot: str(raw.Plot), scenes, people: [...people.values()], dialogue, videos, props: [...props.values()], warnings }
}

function aliRanges(value: unknown) {
  return list(value).flatMap((item) => {
    const match = str(item)?.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/)
    const pair = match ? match.slice(1).map(Number) : list(item)
    const range = span(pair[0], pair[1], 1000)
    return range ? [range] : []
  })
}

function aliResult(raw: Record<string, unknown>, durationMs: number): DramaAnalysis {
  const assets = obj(raw.assets)
  const warnings: DramaAnalysis['warnings'] = []
  const dialogue: DramaAnalysisDialogue[] = []
  const people: DramaAnalysisPerson[] = list(assets.characters).flatMap((value) => {
    const item = obj(value)
    const id = label(item.character_id ?? item.role_id ?? item.id)
    const name = str(item.name ?? item.character_name ?? item.role_name)
    if (!id || !name) return []
    return [{ id, name, aliases: columns(item.aliases), description: str(item.description), appearance: str(item.appearance),
      wardrobe: str(item.costume ?? item.wardrobe), images: [] }]
  })
  const locations = new Map(list(assets.scenes).map((value) => {
    const item = obj(value)
    return [label(item.scene_id), item] as const
  }))
  const scenes = new Map<string, DramaAnalysisScene>()
  for (const [position, value] of list(obj(raw.storyboard).clips).entries()) {
    const item = obj(value)
    const id = label(item.clip_idx) ?? String(position)
    const pair = list(item.time_range)
    const range = span(pair[0], pair[1], 1000)
    const status = str(item.vl_status)
    if (str(item.vl_error) || status && status !== 'ok') {
      warnings.push({ code: status, scope: '/storyboard/clips/' + position, field: 'vl_status', message: str(item.vl_error) ?? '该分镜未完成画面理解' })
    }
    if (!range) continue
    const sceneId = label(list(item.scene_ids)[0]) ?? 'clip-' + id
    const location = locations.get(sceneId)
    const bindings = list(item.automatic_role_bindings)
    const characterIds = people.filter((person) => bindings.some((entry) => {
      const binding = obj(entry)
      return label(binding.character_id ?? binding.role_id ?? binding.id ?? entry) === person.id ||
        str(binding.name ?? binding.role_name ?? entry) === person.name
    })).map(({ id }) => id)
    const segment: DramaAnalysisSegment = { id, ...range, description: str(item.vl_description), prompt: str(item.prompt), characterIds }
    const scene = scenes.get(sceneId) ?? { id: sceneId, ...range, location: str(location?.location),
      description: str(location?.description), images: [], segments: [] }
    scene.startMs = Math.min(scene.startMs, range.startMs)
    scene.endMs = Math.max(scene.endMs, range.endMs)
    scene.segments.push(segment)
    scenes.set(sceneId, scene)
    for (const [index, value] of list(item.lines).entries()) {
      const line = obj(value)
      const relative = span(line.rel_start, line.rel_end, 1000)
      const text = str(line.source_text)
      if (!relative || !text || range.startMs + relative.startMs >= range.endMs) continue
      const speakerId = label(line.character_id ?? line.role_id)
      dialogue.push({ id: id + ':' + index, startMs: range.startMs + relative.startMs,
        endMs: Math.min(range.endMs, range.startMs + relative.endMs), text, translated: str(line.translated_text), speakerId,
        speaker: str(line.speaker) ?? people.find((person) => person.id === speakerId)?.name, emotion: str(line.emotion) })
    }
  }
  const props = list(assets.visual_assets).flatMap((value) => {
    const item = obj(value)
    const id = label(item.asset_id)
    const name = str(item.name)
    if (!id || !name) return []
    const states = list(item.states).map(obj)
    return [{ id, name, description: states.map((state) => str(state.description)).filter(Boolean).join('；') || name,
      segments: states.flatMap((state) => aliRanges(state.time_range)) }]
  })
  return { provider: 'aliyun', taskId: str(raw.task_id) ?? '', scenes: [...scenes.values()], people, dialogue, props, warnings, videos: [{ durationMs }] }
}

export function normalizeDramaResult(receiptValue: unknown, resultValue: unknown, files: Map<string, string>,
  provider: DramaAnalysisProvider, durationMs: number) {
  const receipt = obj(receiptValue)
  const raw = obj(resultValue)
  if (receipt.provider !== provider) throw new Error('云端返回的剧情解析供应商与任务不符')
  const analysis = provider === 'volc' ? volcResult(raw, receipt, files) : aliResult(raw, durationMs)
  if (!analysis.taskId || !analysis.scenes.some(({ segments, description, plot }) => segments.length || description || plot)) {
    throw new Error('云端剧情解析未返回可使用的场次和镜头资料')
  }
  analysis.scenes.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
  analysis.dialogue.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
  return analysis
}

/** Join by positive time overlap. Physical shot IDs, boundaries and media remain the edit anchors. */
export function applyDramaAnalysis(value: StoryboardWorkflow, analysis: DramaAnalysis) {
  const ids = new Map(analysis.people.map(({ id }) => [id, dramaCharacterId(value.id, analysis.provider, id)]))
  value.characters = analysis.people.map((person) => ({ id: ids.get(person.id)!, name: person.name,
    appearance: [person.appearance, person.gender, person.age, person.description].filter(Boolean).join('；'),
    wardrobe: person.wardrobe ?? '', reference: person.images[0] }))
  let previousScene: string | undefined
  const covered: string[] = []
  for (const shot of value.shots) {
    const start = Math.round(shot.beginSeconds! * 1000)
    const end = Math.round(shot.endSeconds! * 1000)
    const overlap = ({ startMs, endMs }: { startMs: number; endMs: number }) => Math.max(0, Math.min(end, endMs) - Math.max(start, startMs))
    const segments = analysis.scenes.flatMap((scene) => scene.segments
      .filter((segment) => overlap(segment) >= Math.max(1, Math.min(end - start, segment.endMs - segment.startMs) * 0.2))
      .map((segment) => ({ scene, segment })))
    const best = segments.reduce<typeof segments[number] | undefined>((best, item) => !best || overlap(item.segment) > overlap(best.segment) ? item : best, undefined)
    const scene = best?.scene ?? analysis.scenes
      .reduce<DramaAnalysisScene | undefined>((best, item) => overlap(item) > (best ? overlap(best) : 0) ? item : best, undefined)
    if (!scene) continue
    const notes = [...new Set(segments.map(({ segment }) => segment.description).filter((description): description is string => !!description))]
    const description = notes.join('\n') || (!scene.segments.length ? scene.description ?? scene.plot ?? '' : '')
    const primary = best?.segment
    const camera = primary?.camera
    const visual = primary?.visual
    const cast = new Map(segments.flatMap(({ segment }) => (segment.appearances ?? []).map((person) => [person.personId, person] as const)))
    const castIds = new Set(segments.flatMap(({ segment }) => segment.characterIds))
    const people = analysis.people.filter(({ id }) => castIds.has(id))
    const details = [camera?.height, camera?.direction, camera?.lens, camera?.scale, camera?.angle, camera?.movement,
      visual?.blur, visual?.color, visual?.style, visual?.lighting].filter(Boolean).join('；')
    const ambience = [...new Set(segments.map(({ segment }) => segment.audio).filter(Boolean))].join('\n')
    const image = primary?.image ?? (scene.segments.some((segment) => segment.image) ? undefined : scene.images[0])
    shot.dramaEvidence = { sceneId: scene.id, sceneTitle: scene.title, plot: scene.plot, segmentIds: segments.filter((entry) => entry.scene === scene).map(({ segment }) => segment.id),
      actions: notes, camera, visual, image }
    const startsScene = !!previousScene && previousScene !== scene.id
    previousScene = scene.id
    if (!description) continue
    Object.assign(shot, { description, location: scene.location || scene.title, scene: scene.description, startsScene,
      scale: camera?.scale, angle: camera?.angle, camera: camera?.movement, ambience,
      roles: people.map(({ name, appearance }) => [name, appearance].filter(Boolean).join(' · ')).join('、'),
      characters: people.map(({ id }) => ids.get(id)!), characterEvidence: people.map(({ id, wardrobe }) =>
        ({ characterId: ids.get(id)!, wardrobe: wardrobe || cast.get(id)?.appearance || '' })),
      views: [], viewsMatchFrames: false, analysisPrompt: [description, details, primary?.prompt].filter(Boolean).join('\n') } satisfies Partial<WorkflowShot>)
    covered.push(shot.id)
  }
  return covered
}

export function dramaDialogue(analysis: DramaAnalysis, durationMs: number): TimedDialogue[] {
  return analysis.dialogue.flatMap(({ id, startMs, endMs, text, speaker, speakerId, emotion, emotionId, voice, translated, delivery }) =>
    startMs < durationMs ? [{ startMs, endMs: Math.min(endMs, durationMs), text, kind: 'drama_analysis',
      evidence: { id, speaker, speakerId, emotion, emotionId, voice, translated, delivery } }] : [])
}
