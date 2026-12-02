import { lstat, mkdir, mkdtemp, readFile, rename, rm, rmdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { extract, list as tarEntries } from 'tar'
import type { DramaAnalysisProvider } from '../../shared/drama-analysis'
import { normalizeDramaResult } from './drama-analysis'
import { checkDramaMarkdown } from './drama-markdown-check'
import type { MaterialAsset } from './material-cloud'
import { fileDigest } from './production-media'

const archiveName = 'analysis.tar.gz'
const receiptName = '_workbench_receipt.json'

async function installDramaArchive(incoming: string, destination: string) {
  try {
    // Windows cannot rename a directory over an empty destination left by an interrupted attempt.
    await rmdir(destination)
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(incoming, destination)
      return
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '') || attempt >= 5) throw cause
      await delay(75 * (attempt + 1))
    }
  }
}

/** Stored package retains the complete vendor JSON, receipt, Markdown and every provided file. */
export async function prepareDramaArchive(root: string, version: number, provider: DramaAnalysisProvider, durationMs: number,
  download: (destination: string) => Promise<string | undefined>) {
  const directory = 'drama-analysis-' + version
  const destination = path.join(root, directory)
  const incoming = await mkdtemp(path.join(root, 'drama-incoming-'))
  const archive = path.join(incoming, archiveName)
  try {
    if (!(await lstat(path.join(destination, archiveName)).catch(() => undefined))?.isFile()) {
      if (!(await download(archive))) return
      const content = path.join(incoming, 'content')
      await mkdir(content)
      const files = new Map<string, string>()
      let expandedBytes = 0
      await extract({ cwd: content, file: archive, strict: true, filter: (name, entry) => {
        if (!('type' in entry) || entry.type !== 'File' && entry.type !== 'OldFile' || name.includes('\\') ||
          name.split('/').some((component) => !component || component === '.' || component === '..' || /[:*?"<>|]/.test(component))) return false
        expandedBytes += entry.size
        if (expandedBytes > 1024 ** 3 || files.size >= 20_000 || files.has(name)) throw new Error('剧情解析压缩包包含异常产物')
        files.set(name, path.posix.join(directory, 'content', name))
        return true
      } })
      const result = await readDramaResult(content, files, provider, durationMs)
      await installDramaArchive(incoming, destination)
      return { analysis: result, archive: path.posix.join(directory, archiveName) }
    }
    const content = path.join(destination, 'content')
    // Reopen the previously verified archive after interruption between install and checkpoint.
    const files = new Map<string, string>()
    await tarEntries({ file: path.join(destination, archiveName), onReadEntry: (entry) => {
      files.set(entry.path, path.posix.join(directory, 'content', entry.path))
    } })
    return { analysis: await readDramaResult(content, files, provider, durationMs), archive: path.posix.join(directory, archiveName) }
  } finally {
    await rm(incoming, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
  }
}

async function readDramaResult(content: string, files: Map<string, string>, provider: DramaAnalysisProvider, durationMs: number) {
  const [receipt, raw] = await Promise.all([receiptName, 'result.json'].map(async (name) =>
    JSON.parse(await readFile(path.join(content, name), 'utf8')) as unknown))
  const analysis = normalizeDramaResult(receipt, raw, files, provider, durationMs)
  if (provider === 'volc') await auditArchivedDramaMarkdown(analysis, content)
  return analysis
}

export async function auditArchivedDramaMarkdown(analysis: ReturnType<typeof normalizeDramaResult>, content: string) {
  const md = path.join(content, 'script.md')
  const info = await lstat(md).catch(() => undefined)
  const text = info?.isFile() && info.size <= 16 * 1024 * 1024 ? await readFile(md, 'utf8').catch(() => undefined) : undefined
  analysis.markdownCheck = checkDramaMarkdown(analysis, text)
}

export async function dramaVideoInput(file: string, sourceHash?: string): Promise<Extract<MaterialAsset, { purpose: 'source_video' }>> {
  const extension = path.extname(file).toLowerCase()
  if (extension !== '.mp4' && extension !== '.mov') throw new Error('云端剧情解析支持 MP4、MOV 原片')
  const snapshot = await stat(file, { bigint: true })
  if (!snapshot.isFile() || snapshot.size === 0n) throw new Error('请选择可读取的分集原片')
  if (snapshot.size > 2n * 1024n ** 3n) throw new Error('上传的分集原片不能超过 2 GiB')
  const assertCurrent = async () => {
    const current = await stat(file, { bigint: true }).catch(() => undefined)
    if (!current?.isFile() || current.dev !== snapshot.dev || current.ino !== snapshot.ino ||
        current.size !== snapshot.size || current.mtimeNs !== snapshot.mtimeNs || current.ctimeNs !== snapshot.ctimeNs) {
      throw new Error('原片已更改或移走，请重新扫描原片')
    }
  }
  const digest = await fileDigest(file)
  await assertCurrent()
  if (BigInt(digest.bytes) !== snapshot.size || sourceHash && sourceHash !== digest.sha256) {
    throw new Error('原片在处理期间发生变化，请重新扫描原片')
  }
  return { file, sha256: digest.sha256, size: digest.bytes, purpose: 'source_video', assertCurrent,
    mime: extension === '.mov' ? 'video/quicktime' : 'video/mp4' }
}
