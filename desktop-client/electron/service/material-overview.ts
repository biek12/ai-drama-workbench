import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { MaterialPoster, MaterialRun, NovelAttribution, OverviewVersion, OverviewVersionKind, OverviewVersions } from '../../shared/materials'
import { findPosterReference, findSynopsis, normalizeImage, readMaterialFile } from './material-media'
import { mediaTool } from './production-media'
import { database } from './settings-store'

export interface OverviewSource {
  id: string
  name: string
  outputTitle: string
  source?: string
  output?: string
}

type ArtworkKind = 'poster' | 'synopsis'
type MaterialFileVersion = { id: string; file: string; label: string; createdAt?: string }
export const originalVersion = 'source'

function completed(id: string, kind: OverviewVersionKind): MaterialRun[] {
  return database().prepare(`
    SELECT json_extract(state_json, '$.run') AS run_json FROM material_run
    WHERE drama_id = ? AND json_extract(state_json, '$.run.kind') = ?
      AND json_extract(state_json, '$.run.state') = 'done'
    ORDER BY created_at DESC, rowid DESC
  `).all(id, kind).map((row) => JSON.parse(String(row.run_json)) as MaterialRun)
}

export function readNovel(id: string): NovelAttribution | undefined {
  const row = database().prepare('SELECT novel FROM drama_overview WHERE drama_id = ?').get(id)
  return typeof row?.novel === 'string' ? JSON.parse(row.novel) as NovelAttribution : undefined
}

export function saveNovel(id: string, novel: NovelAttribution | null): true {
  if (novel !== null) {
    const field = (value: unknown, maximum: number) => typeof value === 'string' && value.trim().length <= maximum
    if (!novel || !field(novel.title, 120) || !novel.title.trim() || ![
      [novel.author, 120], [novel.evidence, 500], [novel.notes, 4000],
    ].every(([value, max]) => value === undefined || field(value, Number(max)))) {
      throw new Error('原小说资料格式无效或超过长度限制')
    }
    novel = { title: novel.title.trim(), author: novel.author?.trim(), evidence: novel.evidence?.trim(), notes: novel.notes?.trim() }
  }
  database().prepare(`
    INSERT INTO drama_overview (drama_id, novel) VALUES (?, ?)
    ON CONFLICT(drama_id) DO UPDATE SET novel = excluded.novel
  `).run(id, novel && JSON.stringify(novel))
  return true
}

function versionColumn(kind: ArtworkKind) {
  return kind === 'synopsis' ? 'synopsis_version' : 'poster_version'
}

function preferredVersion(id: string, kind: ArtworkKind): string | undefined {
  const column = versionColumn(kind)
  const row = database().prepare(`SELECT ${column} AS version FROM drama_overview WHERE drama_id = ?`).get(id)
  return typeof row?.version === 'string' ? row.version : undefined
}

export function saveOverviewVersion(id: string, kind: ArtworkKind, version: string): true {
  const column = versionColumn(kind)
  database().prepare(`
    INSERT INTO drama_overview (drama_id, ${column}) VALUES (?, ?)
    ON CONFLICT(drama_id) DO UPDATE SET ${column} = excluded.${column}
  `).run(id, version)
  return true
}

export function parseSynopsis(bytes: Buffer): string {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()
  const result: unknown = text.startsWith('{') ? JSON.parse(text) : text
  const synopsis = typeof result === 'string' ? result : result && typeof result === 'object'
    ? ('intro' in result ? result.intro : 'synopsis' in result ? result.synopsis : undefined) : undefined
  if (typeof synopsis !== 'string' || !synopsis.trim() || synopsis.length > 4000) throw new Error('云端简介内容无效')
  return synopsis.trim()
}

function generatedFiles(id: string, kind: ArtworkKind): MaterialFileVersion[] {
  return completed(id, kind).flatMap((run) => {
    if (!run.directory) return []
    const name = run.files?.find((file) => path.basename(file) === file && (kind === 'synopsis'
      ? file === '简介.txt' : /(?:海报|poster)\.(?:png|jpe?g|webp)$/i.test(file)))
    return name ? [{
      id: run.id, file: path.join(run.directory, name), label: kind === 'synopsis' ? '生成的简介' : '生成的海报', createdAt: run.createdAt,
    }] : []
  })
}

function candidateOrder<T extends { id: string }>(items: T[], selection?: string): T[] {
  if (!selection) return items
  const selected = items.find(({ id }) => id === selection)
  return selected ? [selected, ...items.filter(({ id }) => id !== selection)] : items
}

async function sourcePosters(input: OverviewSource): Promise<MaterialFileVersion[]> {
  const entries: MaterialFileVersion[] = []
  for (const directory of new Set([input.source, input.output])) {
    if (!directory) continue
    const poster = await findPosterReference(directory)
    if (poster) entries.push({
      id: directory === input.source ? originalVersion : 'output',
      file: poster, label: directory === input.source ? '源素材海报' : '成片海报',
    })
  }
  return entries
}

export async function readOverviewPoster(input: OverviewSource, version?: string): Promise<MaterialPoster | null> {
  const preferred = version ?? preferredVersion(input.id, 'poster')
  const generated = generatedFiles(input.id, 'poster')
  const read = async (items: MaterialFileVersion[]) => {
    for (const item of items) {
      try {
        const png = normalizeImage(await readMaterialFile(item.file, 16 * 1024 * 1024), 640)
        return { image: 'data:image/png;base64,' + png.toString('base64'), source: item.label, versionId: item.id }
      } catch { /* A deleted or invalid cover can be skipped. */ }
    }
    return null
  }
  if (version) {
    const match = generated.find((item) => item.id === version)
    return match ? read([match]) : read((await sourcePosters(input)).filter((item) => item.id === version))
  }
  if (preferred === originalVersion || preferred === 'output') {
    const sources = candidateOrder(await sourcePosters(input), preferred)
    return await read(sources.filter((item) => item.id === preferred)) ?? await read(generated) ?? read(sources)
  }
  return await read(candidateOrder(generated, preferred)) ?? read(await sourcePosters(input))
}

async function readSynopsisVersion(file: MaterialFileVersion) {
  const text = await readMaterialFile(file.file, 65536).then(parseSynopsis).catch(() => undefined)
  return text ? { text, source: file.label, versionId: file.id } : null
}

export async function readOverviewSynopsis(input: OverviewSource) {
  const source = async () => {
    const synopsis = input.source && await findSynopsis(input.source, input.name)
    return synopsis ? { ...synopsis, versionId: originalVersion } : null
  }
  const preferred = preferredVersion(input.id, 'synopsis')
  if (preferred === originalVersion) {
    const original = await source()
    if (original) return original
  }
  for (const item of candidateOrder(generatedFiles(input.id, 'synopsis'), preferred)) {
    const synopsis = await readSynopsisVersion(item)
    if (synopsis) return synopsis
  }
  return source()
}

export async function listOverviewVersions(input: OverviewSource, kind: OverviewVersionKind): Promise<OverviewVersions> {
  if (kind === 'title') {
    const items = new Map<string, OverviewVersion>()
    items.set(input.name, { id: originalVersion, label: input.name })
    const add = (title: string, createdAt?: string) => {
      if (title && title !== input.name && !items.has(title)) items.set(title, { id: 'title:' + title, label: title, createdAt })
    }
    const saved = input.outputTitle.trim()
    add(saved)
    for (const row of database().prepare('SELECT title, saved_at FROM drama_title_history WHERE drama_id = ? ORDER BY saved_at DESC, title').all(input.id)) {
      add(String(row.title), String(row.saved_at))
    }
    for (const run of completed(input.id, 'title')) for (const title of run.titles ?? []) add(title, run.createdAt)
    return { current: items.get(saved)?.id ?? originalVersion, items: [...items.values()] }
  }
  if (kind === 'poster') {
    const items = [...generatedFiles(input.id, 'poster'), ...await sourcePosters(input)]
      .map(({ id, label, createdAt }) => ({ id, label, createdAt }))
    const selected = preferredVersion(input.id, 'poster')
    return { current: items.find(({ id }) => id === selected)?.id ?? items[0]?.id, items }
  }
  if (kind !== 'synopsis') throw new Error('版本类型无效')
  const items: OverviewVersion[] = []
  for (const file of generatedFiles(input.id, 'synopsis')) {
    const synopsis = await readSynopsisVersion(file)
    if (synopsis) items.push({ id: file.id, label: file.label, text: synopsis.text, createdAt: file.createdAt })
  }
  const original = input.source && await findSynopsis(input.source, input.name)
  if (original) items.push({ id: originalVersion, label: '源素材简介', text: original.text })
  const selected = preferredVersion(input.id, 'synopsis')
  return { current: items.find(({ id }) => id === selected)?.id ?? items[0]?.id, items }
}

export async function analyzeOriginalNovel(source?: string): Promise<NovelAttribution[]> {
  if (!source) return []
  const entries = await readdir(source, { withFileTypes: true })
  const notes = entries.filter((entry) => entry.isFile() && /原著|原小说|小说来源|作品信息|剧集信息|视频信息|简介|剧情|版权|授权|改编|credits?|metadata/i.test(entry.name) &&
    /\.(?:txt|md|json|nfo)$/i.test(entry.name))
  const subtitles = entries.filter((entry) => entry.isFile() && /\.(?:srt|ass|vtt)$/i.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
  const findings = new Map<string, NovelAttribution>()
  function record(name: string, text: string) {
    const author = text.match(/(?:原著作者|小说作者|originalAuthor)["']?\s*[:：]\s*["']?([^"\r\n，,；;]{1,120})/i)?.[1]?.trim()
    for (const line of text.split(/\r?\n|\\N/)) {
      if (/(?:并非|不是|未)改编|非小说改编/.test(line)) continue
      const match = line.match(/(?:改编自|改编作品|原著(?:小说)?|原小说|小说来源|根据.{0,16}小说)[^《\r\n]{0,24}《([^》]{1,120})》/)
        ?? line.match(/(?:原著小说|原小说|小说来源|原著书名|original_?novel)["']?\s*[:：]\s*["'《]?([^"》\r\n，,；;]{1,120})/i)
        ?? (/^(?:原著|原小说|小说来源)\.[^.]+$/i.test(name) ? line.match(/^\s*《([^》]{1,120})》\s*$/) : null)
      const title = match?.[1]?.trim()
      if (!title || /^(?:暂无|未知|不详|无|原创|待确认|待核实|网络小说)[。.]?$/.test(title) || findings.has(title)) continue
      findings.set(title, { title, author, evidence: `${name} · ${line.trim()}`.slice(0, 500) })
      if (findings.size >= 12) return
    }
  }
  for (const { name } of new Set([...notes.slice(0, 16), ...subtitles.slice(0, 4), ...subtitles.slice(-4)])) {
    const bytes = await readMaterialFile(path.join(source, name), 128 * 1024).catch(() => undefined)
    if (!bytes) continue
    let text: string
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { text = new TextDecoder('gb18030').decode(bytes) }
    record(name, text)
    if (findings.size >= 12) return [...findings.values()]
  }
  if (!findings.size) {
    const episodes = entries.filter((entry) => entry.isFile() && /\.(?:mp4|mov|mkv|webm|m4v)$/i.test(entry.name))
      .map(({ name }) => name).sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
    const sampled = [...new Set([...episodes.slice(0, 2), ...episodes.slice(-1)])]
    for (const [name, text] of await Promise.all(sampled.map(async (name) => [name, await readVideoCredits(path.join(source, name))] as const))) {
      record(name + '（视频资料）', text)
      if (findings.size >= 12) break
    }
  }
  return [...findings.values()]
}

async function readVideoCredits(file: string): Promise<string> {
  const result = await mediaTool('ffprobe', [
    '-v', 'error', '-show_entries', 'format_tags:stream=index,codec_type,codec_name:stream_tags=language', '-of', 'json', file,
  ], 5000).catch(() => undefined)
  if (!result) return ''
  const video = JSON.parse(result.stdout.toString('utf8')) as {
    format?: { tags?: Record<string, string> }
    streams?: { index: number; codec_type?: string; codec_name?: string; tags?: { language?: string } }[]
  }
  const tags = Object.entries(video.format?.tags ?? {})
    .filter(([key]) => /^(?:comment|description|synopsis|original_?(?:novel|author))$/i.test(key))
    .map(([key, value]) => /original_?novel/i.test(key) ? '原小说：' + value
      : /original_?author/i.test(key) ? '原著作者：' + value : value)
  const tracks = (video.streams ?? []).filter(({ codec_type, codec_name }) => codec_type === 'subtitle' &&
    ['subrip', 'mov_text', 'ass', 'ssa', 'webvtt', 'text'].includes(codec_name ?? ''))
  const track = tracks.find(({ tags }) => /^(?:zh|chi|zho)|cmn/i.test(tags?.language ?? '')) ?? tracks[0]
  if (track) {
    const captions = await mediaTool('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-map', '0:' + track.index,
      '-c:s', 'srt', '-f', 'srt', '-'], 5000).catch(() => undefined)
    if (captions) tags.push(captions.stdout.toString('utf8').replace(/<\/?(?:i|b|u|font)\b[^>]*>/gi, '').slice(0, 128 * 1024))
  }
  return tags.join('\n')
}
