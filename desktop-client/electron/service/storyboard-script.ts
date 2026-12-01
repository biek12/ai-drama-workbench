import { minimumShotMs, type AdaptationRowEdit, type DialogueKind, type PipelineBoard, type ReverseScript, type StoryboardWorkflow, type TimedDialogue, type WorkflowShot } from '../../shared/storyboard-workflow'

export const scriptSubtitleExtensions = ['.srt', '.ass', '.ssa', '.vtt']

export function parseScriptSubtitles(bytes: Uint8Array): TimedDialogue[] {
  let subtitle: string
  if (bytes[0] === 0xff && bytes[1] === 0xfe) subtitle = new TextDecoder('utf-16le').decode(bytes)
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) subtitle = new TextDecoder('utf-16be').decode(bytes)
  else {
    try { subtitle = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    catch { subtitle = new TextDecoder('gb18030').decode(bytes) }
  }
  const timestamp = '(\\d{2,}):([0-5]\\d):([0-5]\\d)[,.](\\d{3})'
  const timeLine = new RegExp('^' + timestamp + '[ \\t]+-->[ \\t]+' + timestamp + '(?:[ \\t].*)?$')
  function toMilliseconds(parts: string[]) {
    const [hours = 0, minutes = 0, seconds = 0, millis = 0] = parts.map(Number)
    return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis
  }
  const cues: TimedDialogue[] = []
  for (const block of subtitle.replace(/\r\n?/g, '\n').split(/\n(?:[ \t]*\n)+/)) {
    const lines = block.trim().split('\n')
    const header = /^\d+$/.test(lines[0]?.trim() ?? '') ? 1 : 0
    const match = lines[header]?.trim().match(timeLine)
    if (!match) continue
    const startMs = toMilliseconds(match.slice(1, 5))
    const endMs = toMilliseconds(match.slice(5, 9))
    const text = lines.slice(header + 1).join('\n').replace(/<\/?(?:i|b|u|s|font)\b[^>]*>/gi, '').trim()
    if (Number.isSafeInteger(endMs) && startMs < endMs && text) cues.push({ startMs, endMs, text })
  }
  return cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
}

export function buildReverseScript(
  shots: WorkflowShot[], subtitles: TimedDialogue[], dialogueSource: ReverseScript['dialogueSource'],
): ReverseScript {
  const intervals = shots.map((shot, index) => {
    const startMs = Math.round((shot.beginSeconds ?? NaN) * 1000)
    const endMs = Math.round((shot.endSeconds ?? NaN) * 1000)
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs || !shot.description.trim()) {
      throw new Error('原片镜头缺少有效的时间范围或画面分析')
    }
    if (index && startMs < Math.round(shots[index - 1]!.endSeconds! * 1000)) throw new Error('原片镜头顺序或边界无效')
    return { startMs, endMs, shot }
  })
  if (!intervals.length) throw new Error('没有可用于反推剧本的镜头')

  const scenes: ReverseScript['scenes'] = []
  let locationKey = ''
  for (const { shot } of intervals) {
    const location = shot.location?.trim() ?? ''
    const key = location.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    let scene = scenes.at(-1)
    if (!scene || shot.startsScene || (key && locationKey && key !== locationKey)) {
      scene = { id: 'scene-' + shot.id, location: '', shotIds: [], title: shot.dramaEvidence?.sceneTitle, plot: shot.dramaEvidence?.plot }
      scenes.push(scene)
      locationKey = ''
    }
    if (key && !locationKey) {
      locationKey = key
      scene.location = location
    }
    scene.shotIds.push(shot.id)
  }

  const cues: ReverseScript['cues'] = []
  let first = 0
  for (const cue of subtitles) {
    while (first < intervals.length && intervals[first]!.endMs <= cue.startMs) first++
    const shotIds: string[] = []
    let primaryShotId: string | undefined
    let longest = 0
    for (let i = first; i < intervals.length && intervals[i]!.startMs < cue.endMs; i++) {
      const { startMs, endMs, shot } = intervals[i]!
      const overlap = Math.min(cue.endMs, endMs) - Math.max(cue.startMs, startMs)
      if (overlap <= 0) continue
      shotIds.push(shot.id)
      if (overlap > longest) {
        primaryShotId = shot.id
        longest = overlap
      }
    }
    if (primaryShotId) cues.push({ ...cue, primaryShotId, shotIds })
  }
  return { dialogueSource, scenes, cues }
}

const dialogueNames: Record<DialogueKind, string> = {
  sidecar: '同名字幕', embedded: '内嵌字幕', ocr: '画面识别', local_speech: '本地音频识别', cloud_speech: '云端音频识别',
  drama_analysis: '剧情解析',
}

export function mergeRecognizedDialogue(ocr: TimedDialogue[], speech: TimedDialogue[]): TimedDialogue[] {
  const supplemental = speech.filter((cue) => !ocr.some((caption) =>
    Math.min(cue.endMs, caption.endMs) - Math.max(cue.startMs, caption.startMs) >= Math.min(350, (cue.endMs - cue.startMs) / 3)))
  return [...ocr, ...supplemental].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
}

function scriptTimecode(milliseconds: number): string {
  const wholeSeconds = Math.floor(milliseconds / 1000)
  return [Math.floor(wholeSeconds / 3600), Math.floor(wholeSeconds / 60) % 60, wholeSeconds % 60]
    .map((part) => String(part).padStart(2, '0')).join(':') + '.' + String(milliseconds % 1000).padStart(3, '0')
}

export function renderReverseScript(script: ReverseScript, shots: WorkflowShot[], references?: ReadonlyMap<string, string>): string {
  const byId = new Map(shots.map((shot, index) => [shot.id, { shot, index }]))
  const dialogueByShot = new Map<string, ReverseScript['cues']>()
  for (const cue of script.cues) {
    const cues = dialogueByShot.get(cue.primaryShotId) ?? []
    cues.push(cue)
    dialogueByShot.set(cue.primaryShotId, cues)
  }
  const scenes = script.scenes.map((scene, index) => {
    const entries = scene.shotIds.map((id) => {
      const { shot, index } = byId.get(id)!
      const time = [shot.beginSeconds!, shot.endSeconds!].map((at) => scriptTimecode(Math.round(at * 1000))).join('–')
      const dialogue = dialogueByShot.get(id)?.map(({ startMs, endMs, text, kind, shotIds, evidence }) => {
        const speaker = [evidence?.speaker, evidence?.emotion].filter(Boolean).join(' · ')
        return `[${scriptTimecode(startMs)}–${scriptTimecode(endMs)}${kind ? ' · ' + dialogueNames[kind] : ''}${shotIds.length > 1 ? ' · 跨镜' : ''}] ${speaker ? speaker + '：' : ''}${text}`
      })
      const frames = shot.views.flatMap((description, index) => {
        if (!description || description === shot.description) return []
        const frame = shot.viewsMatchFrames ? shot.grid[index] : undefined
        return [frame ? `[${scriptTimecode(Math.round(frame.atSeconds * 1000))}] ${description}` : description]
      })
      const camera = Object.values(shot.dramaEvidence?.camera ?? {}).filter(Boolean).join(' · ')
      const visual = Object.values(shot.dramaEvidence?.visual ?? {}).filter(Boolean).join(' · ')
      return [
        `镜头 ${index + 1} [${time}]`,
        references?.get(id),
        shot.roles && '出场人物：' + shot.roles,
        shot.scene && '场景氛围：' + shot.scene,
        '动作：' + shot.description,
        camera && '镜头语言：' + camera,
        visual && '视觉：' + visual,
        shot.ambience && '声音：' + shot.ambience,
        frames.length ? '画面细节：\n' + frames.join('\n') : '',
        dialogue?.length ? '对白记录：\n' + dialogue.join('\n') : '',
      ].filter(Boolean).join('\n')
    })
    return [`第 ${index + 1} 场 · ${scene.location || scene.title || '地点待确认'}`, scene.plot, ...entries].filter(Boolean).join('\n\n')
  })
  return ['对白来源 · ' + script.dialogueSource.label, ...scenes].join('\n\n')
}

/** 优先在段落、行和句子边界分批，所有正文字符都进入请求。 */
function splitScriptForAdaptation(script: string, maxBytes: number): string[] {
  const chunks: string[] = []
  let remaining = script
  while (Buffer.byteLength(remaining) > maxBytes) {
    let end = 0
    let bytes = 0
    for (const character of remaining) {
      bytes += Buffer.byteLength(character)
      if (bytes > maxBytes) break
      end += character.length
    }
    if (!end) throw new Error('剧本分批上限无效')
    const prefix = remaining.slice(0, end)
    const middle = Math.floor(prefix.length / 2)
    const separators = ['\n\n', '\n', '。', '！', '？']
    for (const separator of separators) {
      const at = prefix.lastIndexOf(separator)
      if (at < middle) continue
      end = at + separator.length
      break
    }
    chunks.push(remaining.slice(0, end))
    remaining = remaining.slice(end)
  }
  if (remaining) chunks.push(remaining)
  return chunks
}

export interface AdaptationUnit { scene: number; text: string }

export function scriptScenes(script: string, expectedScenes?: number): string[] {
  const headings = [...script.matchAll(/^第[ \t]*(\d+)[ \t]*场(?=$|[ \t·：:、，。\r])/gm)]
  if (expectedScenes && (headings.length !== expectedScenes || headings.some((heading, index) => Number(heading[1]) !== index + 1))) {
    throw new Error('请保留原剧本按顺序排列的场次标题，再生成改编剧本')
  }
  return headings.length ? headings.map((_, index) => script.slice(index ? headings[index]!.index : 0, headings[index + 1]?.index))
    : [script]
}

export function adaptationBatches(script: string, expectedScenes?: number): AdaptationUnit[][] {
  const scenes = scriptScenes(script, expectedScenes)
  const maxBytes = 18_000
  const batches: AdaptationUnit[][] = []
  let used = maxBytes
  for (const [index, sceneText] of scenes.entries()) {
    const scene = index + 1
    for (const text of splitScriptForAdaptation(sceneText, maxBytes)) {
      const bytes = Buffer.byteLength(text)
      let batch = batches.at(-1)
      if (!batch || used + bytes > maxBytes || batch.at(-1)?.scene === scene) {
        batches.push(batch = [])
        used = 0
      }
      batch.push({ scene, text })
      used += bytes
    }
  }
  return batches
}

export function readAdaptationBatch(result: unknown, batch: AdaptationUnit[]) {
  const record = result as { scenes?: { scene?: unknown; script?: unknown; changes?: unknown }[]; continuity?: unknown } | null
  if (!record || !Array.isArray(record.scenes) || record.scenes.length !== batch.length || typeof record.continuity !== 'string') return
  const scenes: { scene: number; script: string; changes: string }[] = []
  for (const [index, expected] of batch.entries()) {
    const item = record.scenes[index]
    if (item?.scene !== expected.scene || typeof item.script !== 'string' || !item.script.trim() || item.script.length > 50_000 ||
      typeof item.changes !== 'string') return
    scenes.push({ scene: expected.scene, script: item.script.trim(), changes: item.changes.trim().slice(0, 1200) })
  }
  return { scenes, continuity: record.continuity.trim().slice(0, 1800) }
}

export function sourceBoards(value: StoryboardWorkflow): PipelineBoard[] {
  const reverse = value.reverseScript
  if (!value.physicalCuts?.confirmed || !reverse) throw new Error('请先确认原片切镜并完成剧本反推')
  const sceneIds = new Map(reverse.scenes.flatMap(({ id, shotIds }) => shotIds.map((shotId) => [shotId, id])))
  return value.shots.map((shot) => {
    const sceneId = sceneIds.get(shot.id)
    const startMs = Math.round((shot.beginSeconds ?? NaN) * 1000)
    const endMs = Math.round((shot.endSeconds ?? NaN) * 1000)
    if (!sceneId || !shot.sourceClip || !Number.isSafeInteger(endMs - startMs) || startMs >= endMs || !shot.description.trim()) {
      throw new Error('原片分镜缺少片段、场次、时间码或动作记录')
    }
    const actions = shot.dramaEvidence?.actions.length
      ? [...new Set(shot.dramaEvidence.actions.map((action) => action.slice(0, 320)))].slice(0, 6)
      : [shot.description.slice(0, 320)]
    for (const [index, view] of shot.views.entries()) {
      if (!view || view === shot.description || !shot.viewsMatchFrames || !shot.grid[index]) continue
      actions.push(`[${scriptTimecode(Math.round(shot.grid[index]!.atSeconds * 1000))}] ${view.slice(0, 240)}`)
    }
    const characters = value.characters.filter(({ id }) => shot.characters.includes(id))
    const assets = characters.map(({ id, name }) => value.characters.some((item) => item.id !== id && item.name === name) ? `${name} · ${id.slice(0, 6)}` : name)
    return { id: shot.id, description: '', dialogue: '', prompt: '', assets,
      source: { sceneId, shotId: shot.id, startMs, endMs, actions, characterIds: characters.map(({ id }) => id) } }
  })
}

const rowTextLimits = { description: 500, dialogue: 350, camera: 120, prompt: 650, issue: 350 } as const

export function readAdaptationRow(input: unknown, source: NonNullable<PipelineBoard['source']>): AdaptationRowEdit | undefined {
  if (!input || typeof input !== 'object') return
  const row = input as Partial<AdaptationRowEdit>
  const maxDuration = source.endMs - source.startMs
  if (typeof row.durationMs !== 'number' || !Number.isSafeInteger(row.durationMs) ||
    row.durationMs < Math.min(minimumShotMs, maxDuration) || row.durationMs > maxDuration ||
    typeof row.actionIndex !== 'number' || !Number.isSafeInteger(row.actionIndex) || !source.actions[row.actionIndex]) return
  for (const [key, limit] of Object.entries(rowTextLimits)) {
    const value = row[key as keyof typeof rowTextLimits]
    if (typeof value !== 'string' || value.length > limit) return
  }
  if (!row.description?.trim() || !row.camera?.trim() || !row.prompt?.trim()) return
  return { durationMs: row.durationMs, actionIndex: row.actionIndex, description: row.description.trim(), dialogue: row.dialogue!.trim(),
    camera: row.camera.trim(), prompt: row.prompt.trim(), issue: row.issue!.trim() }
}

export function readDirectedRows(input: unknown, boards: PipelineBoard[]): AdaptationRowEdit[] | undefined {
  const rows = (input as { rows?: unknown } | null)?.rows
  if (!Array.isArray(rows) || rows.length !== boards.length) return
  const result: AdaptationRowEdit[] = []
  for (const [index, board] of boards.entries()) {
    const raw = rows[index]
    const row = raw?.shotId === board.source!.shotId ? readAdaptationRow(raw, board.source!) : undefined
    if (!row) return
    result.push(row)
  }
  return result
}

export function renderAdaptation(value: StoryboardWorkflow, boards: PipelineBoard[]): string {
  return value.reverseScript!.scenes.map((scene, index) => {
    const rows = boards.flatMap((board, shotIndex) => {
      if (board.source?.sceneId !== scene.id || !board.edit) return []
      const { startMs, endMs, actions } = board.source
      const { description, dialogue, durationMs, actionIndex, camera } = board.edit
      return [`第 ${shotIndex + 1} 镜 [${scriptTimecode(startMs)}–${scriptTimecode(endMs)}] · ${durationMs / 1000} 秒\n` +
        [description, dialogue && '对白：' + dialogue, '原片动作：' + actions[actionIndex], '运镜：' + camera].filter(Boolean).join('\n')]
    })
    return [`第 ${index + 1} 场${scene.location ? ' · ' + scene.location : ''}`, ...rows].join('\n\n')
  }).join('\n\n')
}
