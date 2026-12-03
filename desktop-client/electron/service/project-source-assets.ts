import { createHash } from 'node:crypto'
import { assetRoleKey, type AssetPersonProfile, type AssetSourceSelection, type CharacterAnalysis, type ProjectSourceAsset, type ProjectSourceState } from '../../shared/personal-assets'
import { reverseTimecode } from '../../shared/reverse-script-cards'
import type { ReverseSceneCards, ReverseScript, StoryboardWorkflow, WorkflowShot } from '../../shared/storyboard-workflow'
import { characterAnalysisJob, characterAnalysisKey, pendingCharacterAnalysis, readCharacterAnalysis, type CharacterEvidence } from './character-analysis'
import { database } from './settings-store'
import { readCanvasSource, type StoredSourceAsset } from './storyboard-source-assets'

type Evidence = { canvasId: string; workflowId: string; episode: string; source: StoredSourceAsset; cards?: ReverseSceneCards[];
  locations?: Record<string, string>; shotWardrobe?: Map<string, Map<string, string>> }
type State = ProjectSourceState & { description: string; file?: string; wardrobe?: string }
type Group = Omit<ProjectSourceAsset, 'states'> & { evidence: Evidence[]; states: State[]; analysis?: CharacterAnalysis }

const identity = (...pieces: string[]) => createHash('sha256').update(JSON.stringify(pieces)).digest('hex').slice(0, 32)
const key = (value: string) => assetRoleKey(value).replace(/\s+/gu, '')
const nonSpecificPlace = /^(?:室内|室外|户外|未知|内景|外景|多个场景|多场景|第\d+场)$/u
const genericPerson = /^(?:男人|女人|男子|女子|男孩|女孩|路人|群众|人群|观众|顾客|配角|其他人物)(?:\d+)?$/u
type Override = { groupId: string; name: string; scope?: 'project' | 'episode' }

function readOverrides(license: string, dramaId: string) {
  const db = database()
  db.exec(`CREATE TABLE IF NOT EXISTS project_source_override (
    license_id TEXT NOT NULL, drama_id TEXT NOT NULL, source_id TEXT NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (license_id, drama_id, source_id)
  )`)
  const rows = db.prepare('SELECT source_id, value FROM project_source_override WHERE license_id = ? AND drama_id = ?').all(license, dramaId)
  return new Map(rows.map((row) => [String(row.source_id), JSON.parse(String(row.value)) as Override]))
}

function readSources(license: string, dramaId: string): Evidence[] {
  const db = database()
  const tables = db.prepare("SELECT count(*) AS total FROM sqlite_master WHERE name IN ('storyboard_workflow', 'storyboard_source_asset')").get()
  if (tables?.total !== 2) return []
  const workflows = db.prepare(`SELECT w.id AS workflowId, json_extract(w.value, '$.analysisImport.canvasId') AS canvasId,
      json_extract(w.value, '$.episode') AS episode, json_extract(w.value, '$.reverseScript') AS script,
      json_extract(w.value, '$.dramaAnalysis.scenes') AS scenes,
      CASE WHEN json_type(w.value, '$.dramaAnalysis') IS NULL THEN json_extract(w.value, '$.shots') END AS frameShots
    FROM storyboard_workflow w
    WHERE w.drama_id = ? AND json_extract(w.value, '$.license') = ? AND json_extract(w.value, '$.outputId') = 'original'
      AND json_type(w.value, '$.analysisImport.canvasId') = 'text'
      AND EXISTS (SELECT 1 FROM json_each(w.value, '$.stages') WHERE json_extract(value, '$.key') = 'script' AND json_extract(value, '$.state') = 'done')
    ORDER BY episode COLLATE NOCASE, w.id`).all(dramaId, license)
  const sources = db.prepare('SELECT value FROM storyboard_source_asset WHERE license_id = ? AND canvas_id = ? ORDER BY rowid')
  return workflows.flatMap((row) => {
    const { episode, workflowId, canvasId } = row as { episode: string; workflowId: string; canvasId: string }
    const script = typeof row.script === 'string' ? JSON.parse(row.script) as ReverseScript : undefined
    const scenes = typeof row.scenes === 'string' ? JSON.parse(row.scenes) as NonNullable<StoryboardWorkflow['dramaAnalysis']>['scenes'] : script?.scenes ?? []
    const locations = Object.fromEntries(scenes.flatMap(({ id, location }) => location ? [[id, location]] : []))
    const shotWardrobe = typeof row.frameShots === 'string' ? new Map((JSON.parse(row.frameShots) as WorkflowShot[]).map((shot) =>
      [shot.id, new Map(shot.characterEvidence?.map(({ characterId, wardrobe }) =>
        [identity(workflowId, 'frames', 'person', characterId), wardrobe]))])) : undefined
    return sources.all(license, canvasId).flatMap(({ value }) => {
      const source = JSON.parse(String(value)) as StoredSourceAsset
      return ['person', 'scene', 'prop'].includes(source.kind) ? [{ episode, workflowId, canvasId, source, cards: script?.cards, locations, shotWardrobe }] : []
    })
  })
}

function groupEvidence(dramaId: string, evidence: Evidence[], overrides: ReadonlyMap<string, Override>): Group[] {
  const people = evidence.filter(({ source }) => source.kind === 'person')
  const namedPeople = new Map<string, Evidence[]>()
  const aliases = new Map<string, Set<string>>()
  for (const item of people) {
    const name = key(item.source.name)
    const named = namedPeople.get(name) ?? []
    named.push(item)
    namedPeople.set(name, named)
    for (const alias of item.source.profile?.aliases ?? []) {
      const label = key(alias)
      const owners = aliases.get(label) ?? new Set<string>()
      owners.add(name)
      aliases.set(label, owners)
    }
  }
  function personKey(item: Evidence): string {
    const name = key(item.source.name)
    const sameName = namedPeople.get(name) ?? []
    if (genericPerson.test(name) || sameName.filter(({ episode }) => episode === item.episode).length > 1) return item.source.id
    // Keep era/body variants distinct as states only when the provider explicitly describes the identity transition.
    const otherName = /^(?:现代|古代|前世|幼年|少年|老年)(.+)$/u.exec(name)?.[1]
    const related = otherName ? namedPeople.get(otherName)?.filter(({ episode }) => episode === item.episode) : undefined
    if (otherName && related?.length === 1) {
      const description = item.source.profile?.description ?? ''
      const target = related[0]!.source
      if (/(?:灵魂穿越|魂穿|同一人|同一人物|同一角色)/u.test(description) && description.includes(target.name)) return otherName
    }
    const owners = aliases.get(name)
    if (owners?.size === 1 && !owners.has(name) && sameName.every(({ episode }) => !(namedPeople.get([...owners][0]!) ?? []).some((row) => row.episode === episode))) return [...owners][0]!
    return name
  }

  const groups = new Map<string, Group>()
  for (const item of evidence) {
    const { source, episode, canvasId, cards, locations } = item
    const scene = source.kind === 'scene' ? cards?.find(({ asset }) => asset?.id === source.id) : undefined
    const location = scene && locations?.[scene.id]?.trim()
    const place = location && !nonSpecificPlace.test(key(location)) ? location : undefined
    const localSceneKey = place ? key(place) : episode + ':' + source.id
    // Scene titles from MediaKit describe story beats. Only explicit location fields establish the same place.
    const scopeKey = source.kind === 'person' ? personKey(item) : source.kind === 'scene' ? localSceneKey : episode + ':' + source.id
    const kind = source.kind as Group['kind']
    const override = overrides.get(source.id)
    const id = override?.groupId ?? identity(dramaId, kind, scopeKey)
    const selection = { canvasId, sourceId: source.id }
    const group: Group = groups.get(id) ?? { id, kind, name: override?.name ?? (place || source.name), scope: override?.scope ?? (kind === 'person' ? 'project' : 'episode'),
      selection, episodes: [], evidence: [], states: [] }
    if (kind === 'person' && key(source.name) === scopeKey && key(group.name) !== scopeKey) {
      if (!override) group.name = source.name
      group.selection = selection
    }
    group.evidence.push(item)
    if (!group.episodes.includes(episode)) group.episodes.push(episode)
    if (kind === 'scene' && group.episodes.length > 1) group.scope = 'project'
    groups.set(id, group)
  }
  return [...groups.values()]
}

function characterEvidence(group: Group): CharacterEvidence {
  const observations = group.evidence.flatMap(({ source, cards, canvasId, workflowId, episode, shotWardrobe }) => {
    const interval = ({ startMs, endMs }: { startMs: number; endMs: number }) => `${startMs}:${endMs}`
    const cardsByTime = new Map((cards ?? []).flatMap((scene) => scene.shots.flatMap((shot) => {
      const person = shot.people.find(({ id }) => id === source.id)
      return person ? [[interval(shot), { shot, scene: scene.title, person }] as const] : []
    })))
    const appearances = new Map(source.profile?.appearances.map((appearance) => [interval(appearance), appearance]))
    return [...new Set([...appearances.keys(), ...cardsByTime.keys()])].flatMap((span) => {
      const evidence = appearances.get(span)
      const card = cardsByTime.get(span)
      const timing = evidence ?? card?.shot
      const wardrobe = evidence?.wardrobe || card?.person.wardrobe || shotWardrobe?.get(card?.shot.shotId ?? '')?.get(source.id)
      if (!timing || timing.endMs <= timing.startMs) return []
      const { startMs, endMs } = timing
      const file = card?.shot.image ?? source.originalReferences.find((ref) => ref.kind === 'frame' && ref.startMs === startMs && ref.endMs === endMs)?.file
      return [{ id: identity(source.id, String(startMs), String(endMs)).slice(0, 16), episode, startMs, endMs, scene: card?.scene, wardrobe,
        appearance: evidence?.appearance, action: evidence?.action || evidence?.description || card?.shot.action, file, workflowId, canvasId, sourceId: source.id }]
    })
  })
  const uniqueShots = new Map(observations.map((shot) => [shot.id, shot]))
  return { id: group.id, name: group.name, profiles: group.evidence.map(({ episode, source: { profile } }) => ({
    episode, aliases: profile?.aliases, appearance: profile?.appearance, wardrobe: profile?.wardrobe,
    description: profile?.description, age: profile?.age, gender: profile?.gender, actor: profile?.actor,
    voices: profile?.voices.flatMap(({ description }) => description?.slice(0, 60) || []).slice(0, 2),
  })), faces: group.evidence.flatMap(({ episode, workflowId, source }) =>
    source.originalReferences.filter(({ kind }) => kind === 'face').slice(0, 1).map(({ file }) => ({ episode, workflowId, file }))),
  observations: [...uniqueShots.values()].sort((a, b) => a.episode.localeCompare(b.episode, 'zh-CN', { numeric: true }) || a.startMs - b.startMs) }
}

function loadCharacterAnalysis(license: string, dramaId: string, group: Group) {
  const evidence = characterEvidence(group)
  const record = readCharacterAnalysis(license, characterAnalysisKey(dramaId, evidence)) ??
    pendingCharacterAnalysis(license, dramaId, group.id)
  group.analysisJob = record && characterAnalysisJob(record)
  group.analysis = record?.result
  if (!group.analysis) return
  const byId = new Map(evidence.observations.map((shot) => [shot.id, shot]))
  group.states = group.analysis.looks.flatMap(({ name, wardrobe, shots, reference }) => {
    const matches = shots.flatMap((id) => byId.get(id) ?? [])
    const frame = byId.get(reference)
    const best = frame ?? matches[0]
    if (!best) return []
    return [{ selection: { canvasId: best.canvasId, sourceId: best.sourceId, stateId: identity(group.id, 'wardrobe', key(name)) },
      label: name, description: wardrobe, wardrobe, file: frame?.file, episode: best.episode, startMs: best.startMs, endMs: best.endMs,
      evidence: matches.map(({ episode, scene, startMs, endMs }) => ({ episode, scene, startMs, endMs })) }]
  })
}

function personProfile(group: Group | undefined, original: StoredSourceAsset): AssetPersonProfile | undefined {
  const profiles = (group?.evidence.map(({ source, episode }) => ({ profile: source.profile, episode })) ??
    [{ profile: original.profile, episode: original.analysisSource.episode }])
    .flatMap(({ profile, episode }) => profile ? [{ profile, episode }] : [])
  const primary = original.profile ?? profiles[0]?.profile
  if (!primary) return
  return { ...primary,
    aliases: [...new Set(profiles.flatMap(({ profile }) => profile.aliases ?? []))],
    names: [...new Map(profiles.flatMap(({ profile }) => (profile.names ?? []).map((name) => [JSON.stringify(name), name] as const))).values()],
    appearances: profiles.flatMap(({ profile, episode }) => profile.appearances.map((appearance) => ({ ...appearance, episode }))),
    voices: [...new Map(profiles.flatMap(({ profile }) => profile.voices.map((voice) => [JSON.stringify(voice), voice] as const))).values()],
    episodeNotes: profiles.flatMap(({ profile, episode }) => profile.description ? [{ episode, description: profile.description }] : []),
  }
}

function sourceStates(group: Group, item: Evidence): State[] {
  const { source, cards, canvasId, episode } = item
  const states: State[] = []
  const label = (title: string, start?: number) => title + (start !== undefined ? ' · ' + reverseTimecode(start) : '')
  function add(title: string, description: string, file?: string, startMs?: number, endMs?: number) {
    const stateId = identity(source.id, title, String(startMs ?? ''))
    states.push({ selection: { canvasId, sourceId: source.id, stateId }, label: label(title, startMs), description,
      episode, startMs, endMs, file })
  }
  if (group.kind !== 'scene' && (group.evidence.length > 1 || source.name !== group.name)) {
    add(source.name + ' · 基础形象', source.description, source.originalReferences[0]?.file)
  }
  for (const scene of cards ?? []) {
    if (group.kind === 'scene' && scene.asset?.id === source.id) {
      const first = scene.shots[0], last = scene.shots.at(-1)
      add(scene.title || source.name, scene.atmosphere || source.description, first?.image, first?.startMs, last?.endMs)
    }
    const appearances = new Map(source.profile?.appearances.map((appearance) => [appearance.startMs, appearance]))
    const seen = new Set<string>()
    for (const [index, shot] of scene.shots.entries()) {
      if (group.kind === 'person') {
        const person = shot.people.find(({ id }) => id === source.id)
        if (!person) continue
        const appearance = appearances.get(shot.startMs)
        const description = [source.profile?.appearance || person.appearance, appearance?.appearance, appearance?.expression].filter(Boolean)
        const distinct = [...new Set(description)].join('。')
        if (!distinct || seen.has(distinct)) continue
        seen.add(distinct)
        add(`${scene.title || '场次'} · 镜头 ${index + 1}`, distinct, shot.image, shot.startMs, shot.endMs)
      } else if (group.kind === 'scene' && scene.asset?.id === source.id && shot.image) {
        const lighting = shot.visual.slice(-2).join(' · ')
        const description = [scene.atmosphere || source.description, lighting && '本镜光色：' + lighting, shot.action && '镜头中的环境线索：' + shot.action].filter(Boolean).join('\n')
        add(`${scene.title || source.name} · 镜头 ${index + 1}`, description, shot.image, shot.startMs, shot.endMs)
      }
    }
  }
  return states
}

function projectGroups(license: string, dramaId: string) {
  return groupEvidence(dramaId, readSources(license, dramaId), readOverrides(license, dramaId))
}

export function projectCharacterEvidence(license: string, { dramaId, roleId }: { dramaId: string; roleId: string }) {
  const group = projectGroups(license, dramaId).find(({ id, kind }) => id === roleId && kind === 'person')
  if (!group) throw new Error('找不到该角色的原片资料')
  return characterEvidence(group)
}

export function projectSourceIdentities(license: string, dramaId: string) {
  return new Map(projectGroups(license, dramaId).flatMap((group) => group.evidence.map(({ source }) => [source.id, {
    id: group.id, kind: group.kind, scope: group.scope, name: group.name,
  }] as const)))
}

export function readProjectSources(license: string, dramaId: string): ProjectSourceAsset[] {
  return projectGroups(license, dramaId).map((group) => {
    if (group.kind === 'person') loadCharacterAnalysis(license, dramaId, group)
    else group.states = group.evidence.flatMap((item) => sourceStates(group, item))
    return { id: group.id, kind: group.kind, name: group.name, scope: group.scope, episodes: group.episodes,
      selection: group.selection, analysisJob: group.analysisJob, states: group.states.map(({ selection, label, episode, startMs, endMs, evidence }) =>
        ({ selection, label, episode, startMs, endMs, evidence })) }
  })
}

export function groupProjectSources(license: string, input: { dramaId: string; id: string; target?: string; scope?: 'episode' | 'project' }) {
  const groups = projectGroups(license, input.dramaId)
  const group = groups.find(({ id }) => id === input.id)
  const target = input.target ? groups.find(({ id }) => id === input.target) : undefined
  if (!group || input.target && (!target || target.id === group.id || target.kind !== group.kind) ||
    input.scope && (group.kind !== 'scene' || target || !['episode', 'project'].includes(input.scope) || input.scope === 'episode' && group.episodes.length > 1) ||
    !input.target && !input.scope) throw new Error('请选择同类的项目资产或有效的场景范围')
  const db = database()
  db.exec('BEGIN IMMEDIATE')
  try {
    const write = db.prepare(`INSERT INTO project_source_override VALUES (?, ?, ?, ?)
      ON CONFLICT(license_id, drama_id, source_id) DO UPDATE SET value = excluded.value`)
    const scope = input.scope ?? (target?.scope === 'project' || group.scope === 'project' ? 'project' : 'episode')
    const value = JSON.stringify({ groupId: target?.id ?? group.id, name: target?.name ?? group.name, scope } satisfies Override)
    for (const { source } of [...group.evidence, ...(target?.evidence ?? [])]) write.run(license, input.dramaId, source.id, value)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function resolveProjectSource(license: string, selection: AssetSourceSelection) {
  const original = readCanvasSource(license, selection)
  const group = projectGroups(license, original.canvas.dramaId)
    .find(({ evidence }) => evidence.some(({ canvasId, source }) => canvasId === selection.canvasId && source.id === selection.sourceId))
  if (group?.kind === 'person') loadCharacterAnalysis(license, original.canvas.dramaId, group)
  else if (group && selection.stateId) group.states = group.evidence.flatMap((item) => sourceStates(group, item))
  const state = selection.stateId && group && (group.states.find(({ selection: ref }) => ref.stateId === selection.stateId &&
    (group.kind === 'person' || ref.canvasId === selection.canvasId && ref.sourceId === selection.sourceId)) ??
    (group.kind === 'person' ? group.evidence.filter(({ canvasId, source }) => canvasId === selection.canvasId && source.id === selection.sourceId)
      .flatMap((item) => sourceStates(group, item)).find(({ selection: ref }) => ref.stateId === selection.stateId) : undefined))
  if (selection.stateId && !state) throw new Error('找不到该镜头的资产状态，请刷新项目资产')
  const selected = state && (state.selection.canvasId !== selection.canvasId || state.selection.sourceId !== selection.sourceId)
    ? readCanvasSource(license, state.selection) : original
  const source: StoredSourceAsset = state ? { ...selected.source, name: group!.name, description: [...state.description].slice(0, 2000).join(''),
    state: { id: selection.stateId!, label: state.label, startMs: state.startMs, endMs: state.endMs },
    originalReferences: state.file ? [{ file: state.file, kind: 'frame', startMs: state.startMs, endMs: state.endMs },
      ...selected.source.originalReferences.filter(({ kind }) => kind === 'face').slice(0, 1)] : selected.source.originalReferences.filter(({ kind }) => !state.wardrobe || kind === 'face') }
    : { ...original.source, name: group?.name ?? original.source.name }
  if (source.kind === 'person') {
    const analysis = group?.analysis
    if (analysis) {
      source.characterAnalysis = { role: analysis.role, uncertainties: analysis.uncertainties }
      source.characterSettings = { identity: analysis.identity, wardrobe: state ? state.wardrobe ?? '' : '' }
    }
    source.description = analysis ? [analysis.identity, state && state.wardrobe].filter(Boolean).join('\n')
      : [source.profile?.appearance, source.profile?.wardrobe].filter(Boolean).join('\n').slice(0, 2000)
    source.profile = personProfile(group, source)
  }
  return { ...selected, source, look: state && state.wardrobe ? state : undefined, lookCount: group?.analysis?.looks.length,
    identity: group ? { id: group.id, scope: group.scope,
    sourceIds: group.evidence.map(({ source }) => source.id) } : undefined }
}
