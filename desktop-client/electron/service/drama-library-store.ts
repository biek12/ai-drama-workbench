import { createHash } from 'node:crypto'
import path from 'node:path'
import type { DramaEpisode, DramaLibrary, DramaSource, LibraryDrama } from '../../shared/production'
import { database } from './settings-store'

interface DramaRow {
  id: string
  directory: string
  name: string
  episodes: string
  error: string | null
  output_title: string
  present: number
}

function pathKey(directory: string): string {
  const normalized = path.normalize(directory)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function readDrama(row: DramaRow): LibraryDrama {
  return {
    id: row.id, name: row.name, outputTitle: row.output_title, available: row.present === 1,
    episodes: JSON.parse(row.episodes) as DramaEpisode[],
    error: row.error ?? undefined,
  }
}

export function getLibrary(directory: string): DramaLibrary {
  const rows = database().prepare('SELECT * FROM drama_library WHERE root_key = ? AND present = 1')
    .all(pathKey(directory)) as unknown as DramaRow[]
  rows.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
  return { directory, dramas: rows.map(readDrama) }
}

export function syncLibrary(directory: string, dramas: DramaSource[], titles?: ReadonlyMap<string, string>): DramaLibrary {
  const connection = database()
  const root = pathKey(directory)
  const upsert = connection.prepare(`
    INSERT INTO drama_library (id, root_key, directory, name, episodes, error, output_title)
    VALUES (?, ?, ?, ?, ?, ?, coalesce(?, ''))
    ON CONFLICT(id) DO UPDATE SET
      directory = excluded.directory, name = excluded.name, present = 1, error = excluded.error,
      episodes = CASE WHEN excluded.error IS NULL THEN excluded.episodes ELSE drama_library.episodes END,
      output_title = coalesce(?, drama_library.output_title)
  `)
  connection.exec('BEGIN IMMEDIATE')
  try {
    connection.prepare('UPDATE drama_library SET present = 0 WHERE root_key = ?').run(root)
    for (const drama of dramas) {
      const id = createHash('sha256').update(pathKey(path.join(directory, drama.name))).digest('hex')
      const title = titles?.get(drama.name) ?? null
      upsert.run(id, root, directory, drama.name, JSON.stringify(drama.episodes), drama.error ?? null, title, title)
    }
    connection.exec('COMMIT')
  } catch (error) {
    connection.exec('ROLLBACK')
    throw error
  }
  return getLibrary(directory)
}

export function getLibraryDrama(id: string): { directory: string; drama: LibraryDrama } | null {
  const row = database().prepare('SELECT * FROM drama_library WHERE id = ?').get(id) as unknown as DramaRow | undefined
  return row ? { directory: row.directory, drama: readDrama(row) } : null
}

export function saveLibraryTitle(id: string, outputTitle: string, remember = false): boolean {
  const db = database()
  const update = db.prepare('UPDATE drama_library SET output_title = ? WHERE id = ? AND present = 1')
  if (!remember) return update.run(outputTitle, id).changes > 0
  db.exec('BEGIN IMMEDIATE')
  try {
    const prior = db.prepare('SELECT output_title FROM drama_library WHERE id = ? AND present = 1').get(id)
    if (typeof prior?.output_title === 'string') {
      const save = db.prepare('INSERT OR IGNORE INTO drama_title_history (drama_id, title, saved_at) VALUES (?, ?, ?)')
      const now = new Date().toISOString()
      for (const title of new Set([prior.output_title.trim(), outputTitle.trim()])) {
        if (title) save.run(id, title, now)
      }
      update.run(outputTitle, id)
    }
    db.exec('COMMIT')
    return Boolean(prior)
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
