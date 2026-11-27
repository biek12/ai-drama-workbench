import { app, nativeImage } from 'electron'
import { randomUUID } from 'node:crypto'
import { constants, existsSync, mkdirSync } from 'node:fs'
import { access, open, realpath, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  defaultPreferences,
  directoryLabels,
  imageEdgeLimit,
  imageLimit,
  maxStoryboardConcurrency,
  transcodePresets,
  videoProcessingModes,
} from '../../shared/settings'
import type { DirectoryField, Preferences, PreferenceSnapshot, ReportProfile, SettingsOperations } from '../../shared/settings'
import { detectDraftDirectory } from './jianying-directory'

export class SettingsError extends Error {}

let db: DatabaseSync | undefined

export function database(): DatabaseSync {
  if (db) return db
  const directory = path.join(app.getPath('userData'), 'workbench-data')
  mkdirSync(directory, { recursive: true })
  const connection = new DatabaseSync(path.join(directory, 'settings.sqlite'))
  try {
    connection.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS license_secret (
        slot TEXT PRIMARY KEY,
        encrypted BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS preferences (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS report_profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL,
        subject TEXT NOT NULL,
        seal BLOB,
        signature BLOB
      );
      CREATE TABLE IF NOT EXISTS drama_library (
        id TEXT PRIMARY KEY,
        root_key TEXT NOT NULL,
        directory TEXT NOT NULL,
        name TEXT NOT NULL,
        episodes TEXT NOT NULL,
        error TEXT,
        output_title TEXT NOT NULL DEFAULT '',
        present INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS drama_library_root ON drama_library(root_key, present);
      CREATE TABLE IF NOT EXISTS material_run (
        id TEXT PRIMARY KEY,
        drama_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        state_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS material_run_drama ON material_run(drama_id, created_at);
      CREATE TABLE IF NOT EXISTS drama_overview (
        drama_id TEXT PRIMARY KEY,
        poster_version TEXT,
        synopsis_version TEXT,
        novel TEXT
      );
      CREATE TABLE IF NOT EXISTS drama_title_history (
        drama_id TEXT NOT NULL,
        title TEXT NOT NULL,
        saved_at TEXT NOT NULL,
        PRIMARY KEY (drama_id, title)
      );
      CREATE TABLE IF NOT EXISTS storyboard_project (
        drama_id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS storyboard_canvas (
        license_id TEXT NOT NULL,
        id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (license_id, id)
      );
      CREATE TABLE IF NOT EXISTS production_run (
        id TEXT PRIMARY KEY,
        license_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        state_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS production_run_license ON production_run(license_id, updated_at);
      INSERT OR IGNORE INTO preferences VALUES (1, 0, '{}');
      INSERT OR IGNORE INTO report_profile VALUES (1, 0, '', NULL, NULL);
    `)
  } catch (error) {
    connection.close()
    throw error
  }
  db = connection
  return connection
}

export function readLicenseSecret(slot: string): Uint8Array | undefined {
  const row = database().prepare('SELECT encrypted FROM license_secret WHERE slot = ?').get(slot)
  return row?.encrypted instanceof Uint8Array ? row.encrypted : undefined
}

export function saveLicenseSecret(slot: string, value: Uint8Array | null): void {
  if (value === null) {
    database().prepare('DELETE FROM license_secret WHERE slot = ?').run(slot)
    return
  }
  database().prepare('INSERT INTO license_secret (slot, encrypted) VALUES (?, ?) ON CONFLICT(slot) DO UPDATE SET encrypted = excluded.encrypted')
    .run(slot, value)
}

export function clearLicenseSecrets(): void {
  database().prepare('DELETE FROM license_secret').run()
}

function storedPreferences(): { revision: number; values: Partial<Preferences> } {
  const row = database().prepare('SELECT revision, value FROM preferences WHERE id = 1').get()
  if (!row || typeof row.value !== 'string') throw new Error('Missing preferences row')
  return { revision: Number(row.revision), values: JSON.parse(row.value) as Partial<Preferences> }
}

export function directoryOverride(field: DirectoryField): string {
  return storedPreferences().values[field] || ''
}

export function defaultDirectory(field: DirectoryField): string {
  const name = { workDir: '剧目素材', outputDir: '转码成片', draftDir: '剪映草稿' }[field]
  const desktopDefault = path.join(app.getPath('documents'), '短剧制作工作台', name)
  try {
    mkdirSync(desktopDefault, { recursive: true })
    return desktopDefault
  } catch {
    const fallback = path.join(app.getPath('userData'), 'workbench-data', name)
    mkdirSync(fallback, { recursive: true })
    return fallback
  }
}

function effectivePreferences(revision: number, stored: Partial<Preferences>): PreferenceSnapshot {
  return {
    revision,
    values: {
      ...defaultPreferences, ...stored, ultra: false,
      workDir: stored.workDir || defaultDirectory('workDir'),
      outputDir: stored.outputDir || defaultDirectory('outputDir'),
      draftDir: stored.draftDir || detectDraftDirectory() || defaultDirectory('draftDir'),
    },
  }
}

export function getPreferences(): PreferenceSnapshot {
  const stored = storedPreferences()
  return effectivePreferences(stored.revision, stored.values)
}

export function getStoryboardConcurrency(): number {
  return storedPreferences().values.storyboardConcurrency ?? defaultPreferences.storyboardConcurrency
}

export function isDirectoryField(field: unknown): field is DirectoryField {
  return typeof field === 'string' && Object.hasOwn(directoryLabels, field)
}

export function isAbsoluteDirectoryInput(input: unknown): input is string {
  if (typeof input !== 'string' || input.length > 32767 || input.includes('\0') || !path.isAbsolute(input)) return false
  // Windows drive-relative roots and device namespaces aren't normal folder selections.
  return process.platform !== 'win32' || /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/?.]+[\\/][^\\/]+)/i.test(input)
}

export function selectableDirectory(current: unknown): string | undefined {
  return isAbsoluteDirectoryInput(current) && existsSync(current) ? current : undefined
}

async function validateDirectory(input: unknown, field: DirectoryField, previous: string): Promise<string> {
  const label = directoryLabels[field]
  if (typeof input !== 'string') throw new SettingsError(`${label}格式无效`)
  const value = input.trim()
  if (!value) return ''
  if (value === previous) return previous
  if (!isAbsoluteDirectoryInput(value)) throw new SettingsError(`${label}须填写完整的目录路径`)

  try {
    const resolved = await realpath(value)
    if (!(await stat(resolved)).isDirectory()) throw new Error('Not a directory')
    await access(resolved, constants.R_OK)
    if (field !== 'workDir') {
      const checkPath = path.join(resolved, `.workbench-access-${randomUUID()}.tmp`)
      const probe = await open(checkPath, 'wx')
      try {
        await probe.close()
      } finally {
        await unlink(checkPath)
      }
    }
    return resolved
  } catch {
    const accessLabel = field === 'workDir' ? '读取' : '读取或写入'
    throw new SettingsError(`${label}不存在或无法${accessLabel}，请选择可用的文件夹`)
  }
}

const toggleFields = [
  'ultra', 'deepProcessing', 'aiIntro', 'aiNotice', 'burnTitle', 'costImage', 'processImage', 'poster',
] as const

function assertRevision(expected: unknown, revision: number): void {
  if (expected !== revision) throw new SettingsError('资料已在其他位置更新，请重新读取后再保存')
}

export async function savePreferences(
  input: SettingsOperations['controller/settings/update'][0],
): Promise<PreferenceSnapshot> {
  const stored = storedPreferences()
  const current = effectivePreferences(stored.revision, stored.values)
  assertRevision(input?.expectedRevision, current.revision)
  const values = input.values
  if (!values || !transcodePresets.some((preset) => preset.value === values.preset)) {
    throw new SettingsError('请选择有效的转码预设')
  }
  if (!videoProcessingModes.some(({ value }) => value === values.videoDecoding) ||
      !videoProcessingModes.some(({ value }) => value === values.videoEncoding)) {
    throw new SettingsError('请选择有效的视频解码和编码方式')
  }
  if (!Number.isInteger(values.concurrency) || values.concurrency < 1 || values.concurrency > 16) {
    throw new SettingsError('处理并发须为 1 至 16 之间的整数')
  }
  const storyboardConcurrency = values.storyboardConcurrency === undefined
    ? current.values.storyboardConcurrency : values.storyboardConcurrency
  if (!Number.isInteger(storyboardConcurrency) || storyboardConcurrency < 1 || storyboardConcurrency > maxStoryboardConcurrency) {
    throw new SettingsError(`分镜任务并发须为 1 至 ${maxStoryboardConcurrency} 之间的整数`)
  }
  if (!Number.isInteger(values.episodeSeconds) || values.episodeSeconds < 55 || values.episodeSeconds > 80) {
    throw new SettingsError('单集最大时长须为 55 至 80 秒之间的整数')
  }
  if (toggleFields.some((key) => typeof values[key] !== 'boolean')) throw new SettingsError('开关设置格式无效')
  if (values.ultra) throw new SettingsError('重炮手开发中，敬请期待')

  async function saveDirectory(field: DirectoryField): Promise<string> {
    const directory = await validateDirectory(values[field], field, current.values[field])
    return directory === current.values[field] ? stored.values[field] || '' : directory
  }
  const next: Preferences = {
    workDir: await saveDirectory('workDir'),
    outputDir: await saveDirectory('outputDir'),
    draftDir: await saveDirectory('draftDir'),
    preset: values.preset,
    videoDecoding: values.videoDecoding,
    videoEncoding: values.videoEncoding,
    concurrency: values.concurrency,
    storyboardConcurrency,
    episodeSeconds: values.episodeSeconds,
    ultra: false,
    deepProcessing: values.deepProcessing,
    aiIntro: values.aiIntro,
    aiNotice: values.aiNotice,
    burnTitle: values.burnTitle,
    costImage: values.costImage,
    processImage: values.processImage,
    poster: values.poster,
  }
  const result = database()
    .prepare('UPDATE preferences SET value = ?, revision = revision + 1 WHERE id = 1 AND revision = ?')
    .run(JSON.stringify(next), current.revision)
  if (!result.changes) assertRevision(current.revision, getPreferences().revision)
  return effectivePreferences(current.revision + 1, next)
}

function imagePreview(value: unknown): string | null {
  return value instanceof Uint8Array ? `data:image/png;base64,${Buffer.from(value).toString('base64')}` : null
}

export function getReportProfile(): ReportProfile {
  const row = database().prepare('SELECT revision, subject, seal, signature FROM report_profile WHERE id = 1').get()
  if (!row || typeof row.subject !== 'string') throw new Error('Missing report profile row')
  return { revision: Number(row.revision), subject: row.subject, seal: imagePreview(row.seal), signature: imagePreview(row.signature) }
}

function validatedPng(bytes: unknown): Buffer<ArrayBuffer> | null {
  if (bytes === null) return null
  const error = new SettingsError('图片无法读取，请选择有效的 PNG、JPEG 或 WebP 图片')
  if (!(bytes instanceof Uint8Array) || bytes.length < 33) throw error
  if (bytes.length > imageLimit) throw new SettingsError('处理后的图片大小须在 5 MB 以内')
  const buffer = Buffer.from(bytes)
  if (buffer.readBigUInt64BE(0) !== 0x89504e470d0a1a0an || buffer.toString('ascii', 12, 16) !== 'IHDR') throw error
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  if (!width || !height || width > imageEdgeLimit || height > imageEdgeLimit || nativeImage.createFromBuffer(buffer).isEmpty()) throw error
  return buffer
}

export function saveReportProfile(input: SettingsOperations['controller/settings/updateReportProfile'][0]): ReportProfile {
  const databaseConnection = database()
  const row = databaseConnection.prepare('SELECT revision, subject, seal, signature FROM report_profile WHERE id = 1').get()
  if (!row || typeof row.subject !== 'string') throw new Error('Missing report profile row')
  const revision = Number(row.revision)
  assertRevision(input?.expectedRevision, revision)
  if (input.subject !== undefined && typeof input.subject !== 'string') throw new SettingsError('制作主体格式无效')
  const subject = input.subject?.trim() ?? row.subject
  const length = Array.from(subject).length
  if (length === 1 || length > 30) throw new SettingsError('制作主体须为 2 至 30 字，清空后可移除主体名称')

  let seal = row.seal instanceof Uint8Array ? row.seal : null
  let signature = row.signature instanceof Uint8Array ? row.signature : null
  if (input.image !== undefined) {
    if (input.image?.slot === 'seal') seal = validatedPng(input.image.png)
    else if (input.image?.slot === 'signature') signature = validatedPng(input.image.png)
    else throw new SettingsError('图片类型无效')
  }
  const updated = databaseConnection
    .prepare('UPDATE report_profile SET subject = ?, seal = ?, signature = ?, revision = revision + 1 WHERE id = 1 AND revision = ?')
    .run(subject, seal, signature, revision)
  if (!updated.changes) assertRevision(revision, getReportProfile().revision)
  return { revision: revision + 1, subject, seal: imagePreview(seal), signature: imagePreview(signature) }
}
