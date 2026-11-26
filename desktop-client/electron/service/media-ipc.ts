import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { app, dialog, ipcMain, shell } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { DraftDrama, DramaLibrary, DramaSource, MediaOperations, OutputEpisodeSelection, RemakeImportMode, RemakeImportSelection } from '../../shared/production'
import type { IPCResult } from '../../shared/settings'
import { storyboardOriginal } from '../../shared/storyboard-workflow'
import { getPreferences, isAbsoluteDirectoryInput, savePreferences, selectableDirectory } from './settings-store'
import { getLibrary, getLibraryDrama, saveLibraryTitle, syncLibrary } from './drama-library-store'
import { licensing } from './license-session'
import { scriptSubtitleExtensions } from './storyboard-script'

const videoExtensions = ['mp4', 'mov', 'mkv', 'avi', 'm4v', 'webm', 'wmv', 'flv', 'ts']
const isVideo = (name: string) => videoExtensions.includes(path.extname(name).slice(1).toLowerCase())
const naturalOrder = new Intl.Collator('zh-CN', { numeric: true })
const importsRoot = (license: string) => path.join(app.getPath('userData'), 'workbench-data', 'remake-imports', createHash('sha256').update(license).digest('hex'))

function remakeLicense(): string {
  const license = licensing.currentLicenseID()
  if (!license) throw new Error('请先激活工作台')
  return license
}

const appending = new Set<string>()
type ImportEpisode = { source: string; name: string; bytes: number; mtime: number; inode: number }
type ImportDraft = { selection: RemakeImportSelection; license: string; episodes: ImportEpisode[]; importing?: boolean }
const importDrafts = new WeakMap<BrowserWindow, ImportDraft>()

function validImportTitle(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name || name.length > 80 || name.startsWith('.') || /[<>:"/\\|?*\p{Cc}]|[. ]$/u.test(name) ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
    throw new Error('请填写有效的剧名，最多 80 个字符')
  }
  return name
}

function importDraft(window: BrowserWindow, id: string): ImportDraft {
  const draft = importDrafts.get(window)
  if (!draft || draft.selection.id !== id || draft.license !== remakeLicense()) throw new Error('本次文件选择已失效，请重新选择')
  return draft
}

export function remakeTitleSource(window: BrowserWindow, id: string, title: string) {
  importDraft(window, id)
  return validImportTitle(title)
}

async function pickImportEpisodes(window: BrowserWindow, mode: RemakeImportMode): Promise<ImportEpisode[] | null> {
  const result = await dialog.showOpenDialog(window, mode === 'directory' ? {
    title: '选择包含原片分集的剧目目录', properties: ['openDirectory'],
  } : {
    title: '选择原剧分集文件', properties: ['openFile', 'multiSelections'],
    filters: [{ name: '视频文件', extensions: videoExtensions }],
  })
  if (result.canceled || !result.filePaths.length) return null
  let files = result.filePaths
  let folder: string | undefined
  if (mode === 'directory') {
    folder = await realpath(files[0]!)
    files = (await readdir(folder, { withFileTypes: true })).filter((entry) => entry.isFile() && isVideo(entry.name))
      .map(({ name }) => path.join(folder!, name))
    if (!files.length) throw new Error('该目录内没有视频，请选择直接存放原片分集的文件夹')
  }
  const episodes: ImportEpisode[] = []
  const seen = new Set<string>()
  for (const selected of files) {
    const source = await realpath(selected)
    const filename = path.basename(source)
    const key = filename.toLowerCase()
    const info = await lstat(source)
    if ((folder && path.dirname(source) !== folder) || !isVideo(filename) || !info.isFile() || !info.size) {
      throw new Error('所选原片无法读取：' + filename)
    }
    if (seen.has(key)) throw new Error('所选分集中存在同名文件：' + filename)
    seen.add(key)
    episodes.push({ source, name: filename, bytes: info.size, mtime: info.mtimeMs, inode: info.ino })
  }
  return episodes.sort((a, b) => naturalOrder.compare(a.name, b.name))
}

function inferImportTitle(episodes: ImportEpisode[], mode: RemakeImportMode): string {
  const folders = new Set(episodes.map(({ source }) => path.dirname(source)))
  const folder = folders.size === 1 ? path.basename(path.dirname(episodes[0]!.source)) : ''
  const separator = /^[\s_.\-—·]+|[\s_.\-—·]+$/g
  const stems = episodes.map(({ name }) => path.parse(name).name.trim())
  const named = stems.map((stem) => stem
    .replace(/(?:第\s*)[0-9零〇一二三四五六七八九十百两]+\s*[集话回]|(?:^|[\s_.\-—·])(?:s\d{1,2}\s*)?(?:episode|ep|e)\s*\d{1,4}(?!\d)|(?:^|[\s_.\-—·])\d{1,4}$/i, ' ')
    .replace(/^\d{1,4}[\s_.\-—·]+/, '').replace(separator, ''))
  const first = named[0] ?? ''
  const numbered = named.map((name) => /^(.*\D)(\d{1,3})$/.exec(name))
  const prefix = numbered[0]?.[1]?.trim()
  const commonNumbered = prefix && numbered.every((match) => match?.[1]?.trim().toLowerCase() === prefix.toLowerCase()) &&
    new Set(numbered.map((match) => match?.[2])).size === episodes.length && episodes.length > 1 ? prefix : ''
  const fromFiles = first && named.every((title) => title.toLowerCase() === first.toLowerCase()) ? first : commonNumbered
  const title = (mode === 'directory' ? folder || fromFiles : fromFiles || folder)
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ').replace(separator, '').slice(0, 80).trim()
  try { return validImportTitle(title) } catch { return '' }
}

async function copyRemakeEpisodes(license: string, episodes: ImportEpisode[], directory: string, name: string, outputTitle?: string) {
  await mkdir(directory, { recursive: true })
  const root = await realpath(directory)
  const destination = path.join(root, name)
  const append = outputTitle === undefined
  if (append && await realpath(destination).catch(() => undefined) !== destination) throw new Error('导入目录无法读取')
  if (!append && await lstat(destination).catch(() => undefined)) throw new Error('本机已导入同名原剧，可在剧目详情中追加分集')
  const lock = process.platform === 'win32' ? destination.toLowerCase() : destination
  if (appending.has(lock)) throw new Error('该剧目正在导入分集')
  appending.add(lock)
  let staging: string | undefined
  let published = false
  const added: string[] = []
  const copiedNames = new Set(episodes.map(({ name: filename }) => filename.toLowerCase()))
  try {
    staging = await mkdtemp(path.join(root, '.import-'))
    for (const item of episodes) {
      const unchanged = async () => {
        const info = await lstat(item.source)
        return info.isFile() && info.size === item.bytes && info.mtimeMs === item.mtime && info.ino === item.inode
      }
      if (!await unchanged()) throw new Error('已选原片发生变化，请重新选择：' + item.name)
      const file = path.join(staging, item.name)
      await copyFile(item.source, file, constants.COPYFILE_EXCL)
      if ((await lstat(file)).size !== item.bytes || !await unchanged()) throw new Error('原片复制期间发生变化：' + item.name)
      for (const extension of scriptSubtitleExtensions) {
        const subtitle = path.parse(item.name).name + extension
        const sourceSubtitle = path.join(path.dirname(item.source), subtitle)
        if (!copiedNames.has(subtitle.toLowerCase()) && (await lstat(sourceSubtitle).catch(() => undefined))?.isFile()) {
          await copyFile(sourceSubtitle, path.join(staging, subtitle), constants.COPYFILE_EXCL)
          copiedNames.add(subtitle.toLowerCase())
        }
      }
    }
    if (remakeLicense() !== license) throw new Error('激活账号已切换，请重新导入')
    if (append) {
      const files = await readdir(staging)
      const existing = new Set((await readdir(destination)).map((file) => file.toLowerCase()))
      const conflict = files.find((file) => existing.has(file.toLowerCase()))
      if (conflict) throw new Error('该剧已包含同名文件：' + conflict)
      for (const file of files) {
        if (remakeLicense() !== license) throw new Error('激活账号已切换，请重新导入')
        const target = path.join(destination, file)
        await copyFile(path.join(staging, file), target, constants.COPYFILE_EXCL)
        added.push(target)
      }
    } else {
      await rename(staging, destination)
      published = true
    }
    const updated = await readDrama(destination)
    if (updated.error || !updated.episodes.length || remakeLicense() !== license) throw new Error('导入后无法读取剧集，请重试')
    const titles = outputTitle === undefined ? undefined : new Map([[name, outputTitle]])
    return syncLibrary(root, [...getLibrary(root).dramas.filter((item) => item.name !== name), updated], titles)
      .dramas.find((item) => item.name === name)!
  } catch (error) {
    if (published && path.dirname(destination) === root && await realpath(destination).catch(() => undefined) === destination) {
      await rm(destination, { recursive: true, force: true }).catch(() => undefined)
    }
    await Promise.all(added.map((file) => rm(file, { force: true }).catch(() => undefined)))
    throw error
  } finally {
    appending.delete(lock)
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function readDrama(dramaPath: string): Promise<DramaSource> {
  const name = path.basename(dramaPath)
  try {
    const entries = await readdir(dramaPath, { withFileTypes: true })
    const names = entries.filter((entry) => entry.isFile() && isVideo(entry.name))
      .map((entry) => entry.name).sort(naturalOrder.compare)
    const episodes: DramaSource['episodes'] = []
    for (const file of names) {
      const info = await lstat(path.join(dramaPath, file)).catch(() => undefined)
      episodes.push({ name: file, bytes: info?.isFile() ? info.size : null })
    }
    return { name, episodes }
  } catch {
    return { name, episodes: [], error: '无法读取分集' }
  }
}

export async function scanDramaLibrary(directory: string): Promise<{ directory: string; dramas: DramaSource[] }> {
  if (!directory) return { directory, dramas: [] }
  if (!isAbsoluteDirectoryInput(directory)) throw new Error('请选择有效的工作目录')
  const entries = await readdir(directory, { withFileTypes: true })
    .catch(() => { throw new Error('工作目录无法读取，请重新选择目录') })
  const names = entries.filter((entry) => entry.isDirectory())
    .map((entry) => entry.name).sort(naturalOrder.compare)
  const dramas: DramaSource[] = []
  for (const name of names) {
    dramas.push(await readDrama(path.join(directory, name)))
  }
  if (!dramas.some((drama) => drama.episodes.length) &&
      entries.some((entry) => entry.isFile() && isVideo(entry.name))) {
    throw new Error('视频直接放在当前目录中。请选择包含各部剧子目录的上一级文件夹')
  }
  return { directory, dramas }
}

async function childDirectories(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.workbench-')).map((entry) => path.join(directory, entry.name))
}

async function hasOutputMarker(directory: string): Promise<boolean> {
  return (await lstat(path.join(directory, '.vkhbug_output')).catch(() => undefined))?.isFile() === true
}

async function outputTitles(directory: string): Promise<Pick<DraftDrama, 'sourceName' | 'outputTitle'> & { sourceId?: string }> {
  try {
    const marker = path.join(directory, '.vkhbug_output')
    const info = await lstat(marker)
    if (!info.isFile() || info.size === 0 || info.size > 4096) return {}
    const { generator, sourceId, sourceName, outputTitle } = JSON.parse(await readFile(marker, 'utf8'))
    if (generator === 'drama-workbench' && typeof sourceName === 'string' && typeof outputTitle === 'string') {
      return { sourceName, outputTitle, sourceId: typeof sourceId === 'string' ? sourceId : undefined }
    }
  } catch { /* Original markers can be empty or non-JSON. */ }
  return {}
}

export async function locateDraftInputs(workDir: string, outputDir: string, names?: ReadonlySet<string>, dramaId?: string): Promise<(DraftDrama & { directory: string })[]> {
  async function resolveRoot(directory: string): Promise<string | undefined> {
    if (!isAbsoluteDirectoryInput(directory)) return
    return realpath(directory).catch(() => undefined)
  }

  const [workRoot, outputRoot] = await Promise.all([resolveRoot(workDir), resolveRoot(outputDir)])
  const candidates = new Map<string, string | undefined>()
  const matches = (directory: string) => !names || names.has(path.basename(directory))
  if (outputRoot && outputRoot !== workRoot) {
    candidates.set(outputRoot, undefined)
    for (const directory of await childDirectories(outputRoot)) {
      candidates.set(directory, undefined)
      // 新版成片统一放在「转码成片/剧名」下，扫描再多看一层以兼容旧目录。
      if (path.basename(directory) === '转码成片') {
        for (const nested of await childDirectories(directory)) candidates.set(nested, undefined)
      }
    }
  }
  if (workRoot) {
    if (matches(workRoot) && await hasOutputMarker(workRoot)) candidates.set(workRoot, undefined)
    for (const directory of await childDirectories(workRoot)) {
      if (!matches(directory)) continue
      if (await hasOutputMarker(directory)) candidates.set(directory, undefined)
      for (const nested of await childDirectories(directory)) {
        if (await hasOutputMarker(nested)) candidates.set(nested, path.basename(directory))
      }
    }
  }
  const dramas: (DraftDrama & { directory: string })[] = []
  for (const [directory, sourceName] of candidates) {
    const { sourceId, ...titles } = await outputTitles(directory)
    const matchesDrama = dramaId && sourceId ? sourceId === dramaId
      : matches(directory) || names?.has(titles.sourceName ?? sourceName ?? '') || names?.has(titles.outputTitle ?? '')
    if (!matchesDrama) continue
    const drama = await readDrama(directory)
    const episodes = drama.episodes.filter(({ bytes }) => bytes !== null && bytes > 0)
    if (episodes.length) {
      dramas.push({ ...drama, episodes, directory, ...titles, sourceName: titles.sourceName ?? sourceName, id: createHash('sha256').update(directory).digest('hex') })
    }
  }
  return dramas.sort((a, b) => naturalOrder.compare(a.name, b.name))
}

export async function scanDraftInputs(workDir: string, outputDir: string, names?: ReadonlySet<string>, dramaId?: string): Promise<DraftDrama[]> {
  return (await locateDraftInputs(workDir, outputDir, names, dramaId)).map(({ id, name, sourceName, outputTitle, error, episodes }) => ({
    id, name, sourceName, outputTitle, error, episodes,
  }))
}

export async function resolveOutputEpisode({ dramaId, outputId, episode }: OutputEpisodeSelection) {
  const record = typeof dramaId === 'string' && getLibraryDrama(dramaId)
  if (!record) throw new Error('找不到这部剧')
  const names = new Set([record.drama.name, record.drama.outputTitle.trim()].filter(Boolean))
  const output = (await locateDraftInputs(record.directory, getPreferences().values.outputDir, names, dramaId))
    .find(({ id }) => id === outputId)
  if (!output?.episodes.some(({ name }) => name === episode)) throw new Error('该集没有可读取的转码成片')
  const file = path.join(output.directory, episode)
  if (await realpath(file).catch(() => undefined) !== file) throw new Error('成片已移动或删除')
  return file
}

export async function resolveStoryboardEpisode(input: OutputEpisodeSelection) {
  if (input.outputId !== storyboardOriginal) return resolveOutputEpisode(input)
  const record = typeof input.dramaId === 'string' ? getLibraryDrama(input.dramaId) : undefined
  if (!record?.drama.available || typeof input.episode !== 'string' || path.basename(input.episode) !== input.episode ||
    !record.drama.episodes.some(({ name }) => name === input.episode)) throw new Error('找不到这部剧的原片分集，请重新扫描')
  const root = await realpath(record.directory)
  const directory = path.join(root, record.drama.name)
  const file = path.join(directory, input.episode)
  if (await realpath(file).catch(() => undefined) !== file || !(await lstat(file)).isFile()) throw new Error('原片已移动或删除')
  return file
}

export function registerMediaIpc(window: BrowserWindow, preview: (file: string) => string): void {
  const channels: (keyof MediaOperations)[] = []
  const workDirectory = () => getPreferences().values.workDir

  function handle<C extends keyof MediaOperations>(
    channel: C, action: (input: MediaOperations[C][0]) => MediaOperations[C][1] | Promise<MediaOperations[C][1]>,
  ): void {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, input: MediaOperations[C][0]): Promise<IPCResult<MediaOperations[C][1]>> => {
      const request_id = randomUUID()
      if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
        return { error: { message: '该窗口无权读取剧目素材' }, request_id }
      }
      try {
        return { data: await action(input), request_id }
      } catch (error) {
        return { error: { message: error instanceof Error ? error.message : '素材读取失败' }, request_id }
      }
    })
    channels.push(channel)
  }

  async function refreshLibrary(): Promise<DramaLibrary> {
    const directory = workDirectory()
    const canonical = await realpath(directory).catch(() => directory)
    let scanned
    try {
      scanned = await scanDramaLibrary(canonical)
    } catch (error) {
      return { ...getLibrary(canonical), scanError: error instanceof Error ? error.message : '工作目录扫描失败' }
    }
    return syncLibrary(scanned.directory, scanned.dramas)
  }

  handle('controller/media/readLibrary', refreshLibrary)
  handle('controller/media/listRemakeImports', async () => {
    const license = remakeLicense()
    const root = await realpath(importsRoot(license)).catch(() => undefined)
    if (!root) return []
    const folders = await readdir(root, { withFileTypes: true })
    const sources = await Promise.all(folders.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.import-'))
      .map((entry) => readDrama(path.join(root, entry.name))))
    if (remakeLicense() !== license) throw new Error('激活账号已切换，请重新读取项目')
    return syncLibrary(root, sources).dramas
  })
  handle('controller/media/pickRemakeImport', async ({ mode }) => {
    if (mode !== 'directory' && mode !== 'files') throw new Error('请选择导入来源')
    if (importDrafts.get(window)?.importing) throw new Error('剧目正在导入')
    const license = remakeLicense()
    const episodes = await pickImportEpisodes(window, mode)
    if (!episodes) return null
    if (remakeLicense() !== license) throw new Error('激活账号已切换，请重新导入')
    if (importDrafts.get(window)?.importing) throw new Error('剧目正在导入')
    const id = createHash('sha256').update(randomUUID()).digest('hex')
    const selection: RemakeImportSelection = { id, mode, originalTitle: inferImportTitle(episodes, mode),
      firstEpisode: episodes[0]!.name, episodeCount: episodes.length, totalBytes: episodes.reduce((sum, episode) => sum + episode.bytes, 0) }
    importDrafts.set(window, { selection, license, episodes })
    return selection
  })
  handle('controller/media/discardRemakeImport', ({ id }): true => {
    const draft = importDrafts.get(window)
    if (draft?.selection.id === id && !draft.importing) importDrafts.delete(window)
    return true
  })
  handle('controller/media/importRemakeFiles', async ({ id, originalTitle, outputTitle }) => {
    const draft = importDraft(window, id)
    if (draft.importing) throw new Error('剧目正在导入')
    const name = validImportTitle(originalTitle)
    if (typeof outputTitle !== 'string' || [...outputTitle].length > 120 || /[<>:"/\\|?*\p{Cc}]/u.test(outputTitle)) {
      throw new Error('新剧名无效，最多 120 个字符')
    }
    const title = outputTitle.trim()
    draft.importing = true
    try {
      const item = await copyRemakeEpisodes(draft.license, draft.episodes, importsRoot(draft.license), name, title === name ? '' : title)
      importDrafts.delete(window)
      return item
    } finally {
      draft.importing = false
    }
  })
  handle('controller/media/addRemakeFiles', async ({ dramaId }) => {
    const record = getLibraryDrama(dramaId)
    const license = remakeLicense()
    const roots = await Promise.all([importsRoot(license), workDirectory()].filter(Boolean).map((directory) => realpath(directory).catch(() => undefined)))
    if (!record?.drama.available || !roots.includes(record.directory)) throw new Error('找不到当前工作目录中的剧目，请重新扫描')
    const episodes = await pickImportEpisodes(window, 'files')
    if (!episodes) return null
    if (remakeLicense() !== license) throw new Error('激活账号已切换，请重新导入')
    return copyRemakeEpisodes(license, episodes, record.directory, record.drama.name)
  })
  handle('controller/media/openWorkDirectory', async (): Promise<true> => {
    const directory = workDirectory()
    if (!isAbsoluteDirectoryInput(directory) || !(await stat(directory).catch(() => undefined))?.isDirectory()) {
      throw new Error('工作目录无法打开，请检查目录是否存在')
    }
    if (await shell.openPath(directory)) throw new Error('无法在资源管理器中打开工作目录')
    return true
  })
  handle('controller/jianying/findInputs', () => {
    const { workDir, outputDir } = getPreferences().values
    return scanDraftInputs(workDir, outputDir)
  })
  handle('controller/media/getDrama', async (input) => {
    if (typeof input?.id !== 'string' || !/^[a-f0-9]{64}$/.test(input.id)) return null
    const record = getLibraryDrama(input.id)
    if (!record) return null
    const directory = path.join(record.directory, record.drama.name)
    const available = (await lstat(directory).catch(() => undefined))?.isDirectory() === true
    const fresh = available ? await readDrama(directory) : undefined
    const { outputDir } = getPreferences().values
    const names = new Set([record.drama.name, record.drama.outputTitle.trim()].filter(Boolean))
    const outputs = await scanDraftInputs(record.directory, outputDir, names, input.id)
    const drama = {
      ...record.drama, available,
      episodes: fresh && !fresh.error ? fresh.episodes : record.drama.episodes,
      error: fresh?.error,
    }
    return { ...record, drama, outputs, checkedAt: new Date().toISOString() }
  })
  handle('controller/media/previewEpisode', async (input) => preview(await resolveStoryboardEpisode(input)))
  handle('controller/media/saveDramaTitle', (input) => {
    if (typeof input?.id !== 'string' || typeof input.outputTitle !== 'string' || input.outputTitle.length > 120) {
      throw new Error('请检查新剧名格式，最多 120 个字符')
    }
    if (!saveLibraryTitle(input.id, input.outputTitle, input.remember === true)) throw new Error('剧目已移出工作目录，请重新扫描')
    return true
  })
  handle('controller/media/pickWorkDirectory', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: '选择包含各部剧子目录的工作目录',
      defaultPath: selectableDirectory(workDirectory()),
      properties: ['openDirectory', 'createDirectory'],
    })
    const directory = result.filePaths[0]
    if (result.canceled || !directory) return null
    const canonical = await realpath(directory)
    const scanned = await scanDramaLibrary(canonical)
    const library = syncLibrary(scanned.directory, scanned.dramas)
    const preferences = getPreferences()
    await savePreferences({ expectedRevision: preferences.revision, values: { ...preferences.values, workDir: canonical } })
    return library
  })
  window.once('closed', () => channels.forEach((channel) => ipcMain.removeHandler(channel)))
}
