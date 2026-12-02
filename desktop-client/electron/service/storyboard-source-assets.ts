import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import { assetRoleKey } from '../../shared/personal-assets'
import type { AssetOriginalReference, AssetSourceSelection, OriginalAsset } from '../../shared/personal-assets'
import { canvasMentionIds, canvasMentionToken, type CanvasAsset, type CanvasOperations, type CanvasProject } from '../../shared/storyboard-canvas'
import { assetText } from './personal-asset-store'
import { database } from './settings-store'

export type StoredSourceAsset = Omit<OriginalAsset, 'originalReferences' | 'generated' | 'generation'> & {
  originalReferences: (AssetOriginalReference & { file: string })[]
}

function sourceDatabase() {
  const db = database()
  db.exec(`CREATE TABLE IF NOT EXISTS storyboard_source_asset (
    license_id TEXT NOT NULL, canvas_id TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (license_id, canvas_id, id)
  )`)
  return db
}

export function readSavedCanvas(license: string, id: string): CanvasProject | null {
  if (typeof id !== 'string') throw new Error('画布编号无效')
  const row = database().prepare('SELECT value FROM storyboard_canvas WHERE license_id = ? AND id = ?').get(license, id)
  return typeof row?.value === 'string' ? JSON.parse(row.value) as CanvasProject : null
}

export function storyboardSourceRoot(source: Pick<NonNullable<CanvasProject['source']>, 'workflowId'>) {
  return path.join(app.getPath('userData'), 'workbench-data', 'storyboard', source.workflowId)
}

/** Save the original references together with the canvas so no @ reference is left without a source. */
export function saveCanvasSources(license: string, canvas: CanvasProject, sources: StoredSourceAsset[]) {
  const db = sourceDatabase()
  db.exec('BEGIN IMMEDIATE')
  try {
    const prior = readSavedCanvas(license, canvas.id)
    if (prior?.assets?.some(({ version }) => version !== undefined)) {
      // Keep edits on canvases created with the earlier asset-library representation.
      const migrated = { ...prior, assets: canvas.assets, source: canvas.source, revision: prior.revision + 1 }
      db.prepare('UPDATE storyboard_canvas SET value = ?, revision = ? WHERE license_id = ? AND id = ?')
        .run(JSON.stringify(migrated), migrated.revision, license, canvas.id)
    }
    db.prepare('INSERT OR IGNORE INTO storyboard_canvas (license_id, id, revision, updated_at, value) VALUES (?, ?, ?, ?, ?)')
      .run(license, canvas.id, canvas.revision, canvas.updatedAt, JSON.stringify(canvas))
    const save = db.prepare('INSERT OR IGNORE INTO storyboard_source_asset VALUES (?, ?, ?, ?)')
    for (const source of sources) save.run(license, canvas.id, source.id, JSON.stringify(source))
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function readCanvasSource(license: string, input: AssetSourceSelection) {
  if (typeof input?.canvasId !== 'string' || typeof input.sourceId !== 'string') throw new Error('原片引用无效')
  const db = sourceDatabase()
  const canvas = readSavedCanvas(license, input.canvasId)
  const row = db.prepare('SELECT value FROM storyboard_source_asset WHERE license_id = ? AND canvas_id = ? AND id = ?')
    .get(license, input.canvasId, input.sourceId)
  if (!canvas?.source || typeof row?.value !== 'string') throw new Error('找不到原片资料')
  return { source: JSON.parse(row.value) as StoredSourceAsset, canvas: canvas.source, root: storyboardSourceRoot(canvas.source) }
}

/** Mark a prop on an original frame and link it to the same shot. */
export function addSourceProp(license: string, input: CanvasOperations['controller/canvas/addSourceProp'][0]): CanvasProject {
  const canvas = readSavedCanvas(license, input?.id)
  if (!canvas?.source || canvas.archived) throw new Error('请打开可编辑的原片画布')
  if (canvas.revision !== input.revision) throw new Error('画布已更新，请重新打开后再保存')
  const shot = canvas.shots.find(({ id }) => id === input.shotId)
  if (!shot?.source) throw new Error('请选择原片镜头')
  const name = assetText(input.name, '道具名称', 80)
  const description = assetText(input.description, '道具说明', 2000, true)
  const assets = canvas.assets ??= []
  const current = assets.find((asset) => asset.kind === 'prop' && assetRoleKey(asset.name) === assetRoleKey(name))
  const id = current?.id ?? randomUUID()
  const preferred = name.replace(/[{}]/g, '').trim() || '道具'
  let mention = current?.mention ?? preferred
  if (!current) {
    const used = new Set(assets.map(({ mention }) => mention))
    if (used.has(mention)) mention += '（道具）'
    for (let suffix = 2; used.has(mention); suffix++) mention = preferred + '（道具）' + suffix
    const item: CanvasAsset = { id, kind: 'prop', name, mention }
    assets.push(item)
  }
  const { image, startMs, endMs } = shot.source
  const db = sourceDatabase()
  const existing = current && db.prepare('SELECT value FROM storyboard_source_asset WHERE license_id = ? AND canvas_id = ? AND id = ?')
    .get(license, canvas.id, id)
  const stored = typeof existing?.value === 'string' ? JSON.parse(existing.value) as StoredSourceAsset : undefined
  const originalReferences = [...(stored?.originalReferences ?? [])]
  if (image && !originalReferences.some(({ file }) => file === image)) originalReferences.push({ kind: 'frame', file: image, startMs, endMs })
  const provider = canvas.source.provider ?? stored?.analysisSource.provider ?? 'frames'
  const source: StoredSourceAsset = { id, name: stored?.name ?? name, kind: 'prop', description: description || stored?.description || '',
    analysisSource: { provider, episode: canvas.source.episode }, originalReferences }
  shot.sourcePropIds = [...new Set([...(shot.sourcePropIds ?? []), id])]
  const prompt = (shot.prompt || '').trim()
  const mentions = canvasMentionIds([prompt, shot.dialogue].filter(Boolean).join('\n'), assets)
  if (!mentions.includes(id)) {
    const token = canvasMentionToken(mention)
    const next = [token, prompt].filter(Boolean).join('\n')
    if (next.length > 16000) throw new Error('请先缩短当前镜头的提示词')
    shot.prompt = next
  }
  shot.mentions = canvasMentionIds([shot.prompt, shot.dialogue].filter(Boolean).join('\n'), assets)
  canvas.revision++
  canvas.updatedAt = new Date().toISOString()
  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare(`INSERT INTO storyboard_source_asset VALUES (?, ?, ?, ?)
      ON CONFLICT(license_id, canvas_id, id) DO UPDATE SET value = excluded.value`)
      .run(license, canvas.id, id, JSON.stringify(source))
    db.prepare('UPDATE storyboard_canvas SET value = ?, revision = ?, updated_at = ? WHERE license_id = ? AND id = ?')
      .run(JSON.stringify(canvas), canvas.revision, canvas.updatedAt, license, canvas.id)
    db.exec('COMMIT')
    return canvas
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
