import { createHash, randomUUID } from 'node:crypto'
import { nativeImage } from 'electron'
import { assetBindingKey, assetKinds } from '../../shared/personal-assets'
import type { AssetBindingChange, AssetDetail, AssetDraft, AssetImageSlot, AssetVersion, PersonalAsset, ProjectAssetBinding } from '../../shared/personal-assets'
import { getLibraryDrama } from './drama-library-store'
import { licensing } from './license-session'
import { normalizeImage } from './material-media'
import { database } from './settings-store'

type StoredAsset = Omit<PersonalAsset, 'viewCount' | 'cover' | 'hasPortrait'> & { images: (string | null)[]; portraitId?: string }
let initialized = false

export function assetDatabase() {
  const db = database()
  if (!initialized) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS personal_asset (
        license_id TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, record TEXT NOT NULL,
        PRIMARY KEY (license_id, id, version)
      );
      CREATE TABLE IF NOT EXISTS personal_asset_image (
        license_id TEXT NOT NULL, id TEXT NOT NULL, image BLOB NOT NULL, thumbnail BLOB NOT NULL,
        PRIMARY KEY (license_id, id)
      );
      CREATE TABLE IF NOT EXISTS personal_asset_binding (
        license_id TEXT NOT NULL, drama_id TEXT NOT NULL, slot TEXT NOT NULL, record TEXT NOT NULL,
        PRIMARY KEY (license_id, drama_id, slot)
      );
      CREATE TABLE IF NOT EXISTS personal_asset_generation (
        license_id TEXT NOT NULL, id TEXT NOT NULL, record TEXT NOT NULL,
        PRIMARY KEY (license_id, id)
      );
      CREATE TABLE IF NOT EXISTS personal_asset_candidate (
        license_id TEXT NOT NULL, id TEXT NOT NULL, image BLOB NOT NULL,
        PRIMARY KEY (license_id, id)
      );
    `)
    initialized = true
  }
  return db
}

export function assetLicense(): string {
  const license = licensing.currentLicenseID()
  if (!license) throw new Error('请先激活工作台')
  return license
}

export function assetText(input: unknown, field: string, limit: number, optional = false) {
  const value = typeof input === 'string' ? input.trim() : ''
  if ((!optional && !value) || [...value].length > limit) throw new Error(`${field}需填写 ${optional ? '0' : '1'} 至 ${limit} 个字`)
  return value
}

export function validAssetProject(dramaId: string) {
  const entry = typeof dramaId === 'string' ? getLibraryDrama(dramaId) : null
  if (!entry?.drama.available) throw new Error('剧目不可用，请在工作目录中重新扫描')
  return entry.drama
}

function findPersonalAsset(license: string, input: { id: string; version?: number }): StoredAsset | undefined {
  const db = assetDatabase()
  const row = input.version === undefined
    ? db.prepare('SELECT record FROM personal_asset WHERE license_id = ? AND id = ? ORDER BY version DESC LIMIT 1').get(license, input.id)
    : db.prepare('SELECT record FROM personal_asset WHERE license_id = ? AND id = ? AND version = ?').get(license, input.id, input.version)
  if (typeof row?.record === 'string') return JSON.parse(row.record) as StoredAsset
}

export function readPersonalAsset(license: string, input: { id: string; version?: number }): StoredAsset {
  const asset = findPersonalAsset(license, input)
  if (!asset) throw new Error('资产或该版本不存在')
  return asset
}

export function requireCurrentAsset(license: string, input: AssetVersion): StoredAsset {
  const value = readPersonalAsset(license, { id: input.id })
  if (value.version !== input.version) throw new Error('资产已更新，请重新打开最新版本')
  return value
}

function insert(license: string, value: StoredAsset) {
  assetDatabase().prepare('INSERT INTO personal_asset VALUES (?, ?, ?, ?)').run(license, value.id, value.version, JSON.stringify(value))
  return value
}

export type AssetScope = Pick<StoredAsset, 'projectId' | 'roleName' | 'sources' | 'originalSource' | 'projectSource'>

export function createPersonalAsset(license: string, input: AssetDraft, project?: AssetScope, id: string = randomUUID()) {
  if (!Object.hasOwn(assetKinds, input?.kind)) throw new Error('请选择有效的资产类别')
  return insert(license, {
    id, kind: input.kind, name: assetText(input.name, '资产名称', 80),
    description: assetText(input.description, '外观与设定', 2000, true), version: 1, reviewed: false,
    updatedAt: new Date().toISOString(), images: [null, null, null], ...project,
  })
}

export function generatedPersonalAsset(license: string, id: string, input: AssetDraft, scope: AssetScope) {
  return findPersonalAsset(license, { id }) ?? createPersonalAsset(license, input, scope, id)
}

export function forkAssetGeneration(license: string, id: string, input: AssetVersion) {
  const row = assetDatabase().prepare('SELECT record FROM personal_asset WHERE license_id = ? AND id = ? ORDER BY version DESC LIMIT 1').get(license, id)
  if (typeof row?.record === 'string') return JSON.parse(row.record) as StoredAsset
  const current = readPersonalAsset(license, input)
  return insert(license, { ...current, id, version: 1, name: [...current.name].slice(0, 72).join('') + ' · 生成版',
    reviewed: false, updatedAt: new Date().toISOString() })
}

export function editPersonalAsset(license: string, input: AssetVersion & Pick<AssetDraft, 'name' | 'description'>) {
  const current = requireCurrentAsset(license, input)
  const name = assetText(input.name, '资产名称', 80)
  const description = assetText(input.description, '外观与设定', 2000, true)
  if (name === current.name && description === current.description) return current
  return insert(license, { ...current, name, description, version: current.version + 1, updatedAt: new Date().toISOString() })
}

export function promotePersonalAsset(license: string, input: AssetVersion) {
  const asset = readPersonalAsset(license, input)
  if (!asset.projectId || !asset.reviewed) throw new Error('请先确认本剧素材')
  const id = createHash('sha256').update(`shared-asset:${asset.id}:${asset.version}`).digest('hex').slice(0, 32)
  return findPersonalAsset(license, { id }) ?? insert(license, { ...asset, id, version: 1, projectId: undefined, roleName: undefined,
    projectSource: undefined, sources: undefined, originalSource: undefined, updatedAt: new Date().toISOString() })
}

function personalImage(license: string, id: string, thumbnail = false): Buffer {
  const row = assetDatabase().prepare(`SELECT ${thumbnail ? 'thumbnail' : 'image'} AS content FROM personal_asset_image WHERE license_id = ? AND id = ?`).get(license, id)
  if (!(row?.content instanceof Uint8Array)) throw new Error('参考图片不存在')
  return Buffer.from(row.content)
}

export function assetReferenceImage(license: string, asset: StoredAsset): Buffer | undefined {
  const image = asset.portraitId || asset.images.find((id) => id)
  return image ? personalImage(license, image) : undefined
}

const dataURL = (bytes: Buffer) => 'data:image/png;base64,' + bytes.toString('base64')

function publicAsset(license: string, value: StoredAsset): PersonalAsset {
  const { images, portraitId, ...fields } = value
  const cover = portraitId || images.find((id) => id)
  return { ...fields, viewCount: images.filter(Boolean).length, hasPortrait: Boolean(portraitId), cover: cover ? dataURL(personalImage(license, cover, true)) : undefined }
}

export function assetDetails(license: string, value: StoredAsset): AssetDetail {
  return { ...publicAsset(license, value), views: value.images.map((id) => id ? dataURL(personalImage(license, id)) : null),
    portrait: value.portraitId ? dataURL(personalImage(license, value.portraitId)) : undefined }
}

export function listPersonalAssets(license: string): PersonalAsset[] {
  const rows = assetDatabase().prepare(`
    SELECT a.record FROM personal_asset a WHERE a.license_id = ? AND json_extract(a.record, '$.analysisSource') IS NULL AND a.version = (
      SELECT MAX(b.version) FROM personal_asset b WHERE b.license_id = a.license_id AND b.id = a.id
    ) ORDER BY json_extract(a.record, '$.updatedAt') DESC
  `).all(license)
  return rows.map(({ record }) => publicAsset(license, JSON.parse(String(record)) as StoredAsset))
}

export function generatedAssetForSource(license: string, sourceIds: string[], groupId?: string, stateId?: string): AssetVersion | undefined {
  const row = assetDatabase().prepare(`SELECT id, version FROM personal_asset WHERE license_id = ?
    AND (json_extract(record, '$.projectSource.id') = ? OR json_extract(record, '$.originalSource.sourceId') IN (SELECT value FROM json_each(?)))
    AND json_extract(record, '$.originalSource.stateId') IS ? ORDER BY rowid DESC LIMIT 1`)
    .get(license, groupId ?? null, JSON.stringify(sourceIds), stateId ?? null)
  if (typeof row?.id === 'string' && typeof row.version === 'number') return { id: row.id, version: row.version }
}

function applyAssetViews(license: string, current: StoredAsset, views: ReadonlyMap<AssetImageSlot, Buffer>, complete?: (asset: AssetVersion) => void) {
  const prepared = [...views].map(([angle, bytes]) => {
    if (angle === 'portrait' ? current.kind !== 'person' : ![0, 1, 2].includes(angle)) throw new Error('参考图类型无效')
    const image = normalizeImage(bytes)
    return { id: randomUUID(), angle, image, thumbnail: normalizeImage(image, 208) }
  })
  const statement = assetDatabase().prepare('INSERT INTO personal_asset_image VALUES (?, ?, ?, ?)')
  const images = [...current.images]
  let portraitId = current.portraitId
  for (const entry of prepared) {
    statement.run(license, entry.id, entry.image, entry.thumbnail)
    if (entry.angle === 'portrait') portraitId = entry.id
    else images[entry.angle] = entry.id
  }
  const asset = insert(license, { ...current, images, portraitId, reviewed: false, version: current.version + 1, updatedAt: new Date().toISOString() })
  complete?.({ id: asset.id, version: asset.version })
  return asset
}

export function assetTransaction<T>(action: () => T) {
  const db = assetDatabase()
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function saveAssetViews(license: string, input: AssetVersion, views: ReadonlyMap<AssetImageSlot, Buffer>, complete?: (asset: AssetVersion) => void) {
  return assetTransaction(() => applyAssetViews(license, requireCurrentAsset(license, input), views, complete))
}

/** A new asset is visible only after its generated images and the successful job have committed. */
export function saveNewAssetViews(license: string, id: string, draft: AssetDraft, scope: AssetScope,
  views: ReadonlyMap<AssetImageSlot, Buffer>, complete: (asset: AssetVersion) => void) {
  return assetTransaction(() => applyAssetViews(license, generatedPersonalAsset(license, id, draft, scope), views, complete))
}

export function approveAssetViews(license: string, input: AssetVersion) {
  const current = requireCurrentAsset(license, input)
  if (current.images.length !== 3 || current.images.some((image) => !image)) throw new Error('请先补齐三张参考图')
  const value = { ...current, reviewed: true, updatedAt: new Date().toISOString() }
  assetDatabase().prepare('UPDATE personal_asset SET record = ? WHERE license_id = ? AND id = ? AND version = ?')
    .run(JSON.stringify(value), license, value.id, value.version)
  return value
}

export function assetBindings(license: string, dramaId: string, includeCovers = false): ProjectAssetBinding[] {
  const bindings = assetDatabase().prepare('SELECT record FROM personal_asset_binding WHERE license_id = ? AND drama_id = ? ORDER BY slot')
    .all(license, dramaId).map(({ record }) => JSON.parse(String(record)) as ProjectAssetBinding)
  return includeCovers ? bindings.map((binding) => ({ ...binding, cover: publicAsset(license, readPersonalAsset(license, binding.asset)).cover })) : bindings
}

export function assetUsage(license: string, id: string): ProjectAssetBinding[] {
  return assetDatabase().prepare(`SELECT record FROM personal_asset_binding WHERE license_id = ?
    AND json_extract(record, '$.asset.id') = ? ORDER BY drama_id, slot`)
    .all(license, id).map(({ record }) => JSON.parse(String(record)) as ProjectAssetBinding)
}

export function unbindPersonalAsset(license: string, input: ProjectAssetBinding): boolean {
  const result = assetDatabase().prepare(`DELETE FROM personal_asset_binding WHERE license_id = ? AND drama_id = ? AND slot = ?
    AND json_extract(record, '$.asset.id') = ? AND json_extract(record, '$.asset.version') = ?`)
    .run(license, input.dramaId, assetBindingKey(input), input.asset.id, input.asset.version)
  return Number(result.changes) > 0
}

export function projectAssetDirections(license: string, dramaId: string, episode?: string): string {
  const directions = assetBindings(license, dramaId).filter(({ projectSource }) => !projectSource || !projectSource.stateId &&
    (projectSource.scope === 'project' || projectSource.episode === episode)).slice(0, 20).map((binding) => {
    const asset = readPersonalAsset(license, binding.asset)
    const heading = binding.roleName ? '角色 ' + binding.roleName : assetKinds[binding.kind].label + ' ' + binding.name
    return heading + '（' + binding.name + ' v' + asset.version + '）：' + (asset.description || '遵循已核对的设定')
  })
  return directions.length ? '本剧资产设定，仅在该镜涉及对应角色、场景或服饰时使用：\n' + directions.join('\n').slice(0, 1100) : ''
}

export function bindPersonalAsset(license: string, input: AssetBindingChange): ProjectAssetBinding {
  validAssetProject(input.dramaId)
  const value = readPersonalAsset(license, input)
  if (value.kind === 'face') throw new Error('人脸参考可在合成剧内角色时使用')
  if (!value.reviewed) throw new Error('请先核对资产三视图')
  if (value.projectId && value.projectId !== input.dramaId) throw new Error('专属角色只能绑定到所属剧目')
  const roleName = value.kind === 'person' ? value.roleName || assetText(input.roleName, '剧中角色名', 80) : undefined
  const binding: ProjectAssetBinding = { dramaId: input.dramaId, asset: { id: value.id, version: value.version }, kind: value.kind, name: value.name,
    roleName, projectSource: value.projectSource }
  const slot = assetBindingKey(binding)
  const db = assetDatabase()
  const row = db.prepare('SELECT record FROM personal_asset_binding WHERE license_id = ? AND drama_id = ? AND slot = ?')
    .get(license, input.dramaId, slot)
  if (typeof row?.record === 'string') {
    const { asset } = JSON.parse(row.record) as ProjectAssetBinding
    if ((asset.id !== value.id || asset.version !== value.version) &&
      (asset.id !== input.replaces?.id || asset.version !== input.replaces.version)) throw new Error('这个角色或素材已有绑定，请重新查看当前引用后再替换')
  } else if (input.replaces) throw new Error('原绑定已移除，请重新查看当前引用')
  db.prepare(`INSERT INTO personal_asset_binding VALUES (?, ?, ?, ?) ON CONFLICT(license_id, drama_id, slot) DO UPDATE SET record = excluded.record`)
    .run(license, input.dramaId, slot, JSON.stringify(binding))
  return binding
}

export function splitAssetViews(bytes: Buffer): Map<AssetImageSlot, Buffer> {
  const image = nativeImage.createFromBuffer(bytes)
  const { width, height } = image.getSize()
  if (image.isEmpty() || width < 360 || height < 120 || width <= height) throw new Error('请选择可拆分的横向三联图，至少 360 × 120 像素')
  const views = new Map<AssetImageSlot, Buffer>()
  for (const angle of [0, 1, 2] as const) {
    const x = Math.floor(width * angle / 3)
    views.set(angle, image.crop({ x, y: 0, width: Math.floor(width * (angle + 1) / 3) - x, height }).toPNG())
  }
  return views
}

export function assetReferenceSheet(images: Buffer[]): Buffer {
  if (images.length === 1) return nativeImage.createFromBuffer(normalizeImage(images[0]!, 1200)).toJPEG(88)
  const cell = 480
  const width = cell * images.length
  const raster = Buffer.alloc(width * cell * 4, 255)
  images.forEach((bytes, index) => {
    const image = nativeImage.createFromBuffer(normalizeImage(bytes, cell))
    const size = image.getSize()
    const bitmap = image.toBitmap()
    const x = index * cell + Math.floor((cell - size.width) / 2)
    const y = Math.floor((cell - size.height) / 2)
    for (let row = 0; row < size.height; row++) {
      bitmap.copy(raster, ((y + row) * width + x) * 4, row * size.width * 4, (row + 1) * size.width * 4)
    }
  })
  return nativeImage.createFromBitmap(raster, { width, height: cell }).toJPEG(88)
}
