import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { dialog, ipcMain, shell } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { DraftDrama, DramaLibrary, DramaSource, MediaOperations, OutputEpisodeSelection } from '../../shared/production'
import type { IPCResult } from '../../shared/settings'
import { getPreferences, isAbsoluteDirectoryInput, savePreferences, selectableDirectory } from './settings-store'
import { getLibrary, getLibraryDrama, saveLibraryTitle, syncLibrary } from './drama-library-store'

const videoExtension = /\.(mp4|mov|mkv|avi|m4v|webm|wmv|flv|ts)$/i
const naturalOrder = new Intl.Collator('zh-CN', { numeric: true })

export async function readDrama(dramaPath: string): Promise<DramaSource> {
  const name = path.basename(dramaPath)
  try {
    const entries = await readdir(dramaPath, { withFileTypes: true })
    const names = entries.filter((entry) => entry.isFile() && videoExtension.test(entry.name))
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
      entries.some((entry) => entry.isFile() && videoExtension.test(entry.name))) {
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
  handle('controller/media/previewEpisode', async (input) => preview(await resolveOutputEpisode(input)))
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
