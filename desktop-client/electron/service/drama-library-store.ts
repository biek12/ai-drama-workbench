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

export function syncLibrary(directory: string, dramas: DramaSource[]): DramaLibrary {
  const connection = database()
  const root = pathKey(directory)
  const upsert = connection.prepare(`
    INSERT INTO drama_library (id, root_key, directory, name, episodes, error)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      directory = excluded.directory, name = excluded.name, present = 1, error = excluded.error,
      episodes = CASE WHEN excluded.error IS NULL THEN excluded.episodes ELSE drama_library.episodes END
  `)
  connection.exec('BEGIN IMMEDIATE')
  try {
    connection.prepare('UPDATE drama_library SET present = 0 WHERE root_key = ?').run(root)
    for (const drama of dramas) {
      const id = createHash('sha256').update(pathKey(path.join(directory, drama.name))).digest('hex')
      upsert.run(id, root, directory, drama.name, JSON.stringify(drama.episodes), drama.error ?? null)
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

export function saveLibraryTitle(id: string, outputTitle: string): boolean {
  return database().prepare('UPDATE drama_library SET output_title = ? WHERE id = ? AND present = 1').run(outputTitle, id).changes > 0
}
