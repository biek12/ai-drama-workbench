import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import { create, extract } from 'tar'

export interface MediaKitGrant {
  delivery: 'mediakit'
  method: string
  url: string
  script_url?: string
  expires_at: string
  receipt: Record<string, unknown>
}

const jsonLimit = 32 * 1024 ** 2
const scriptLimit = 8 * 1024 ** 2
const receiptName = '_workbench_receipt.json'

export function dramaEntryName(name: string) {
  const clean = name.replace(/^\.\//, '')
  return clean.length <= 480 && !clean.includes('\\') && clean.split('/').every((part) =>
    part && part !== '.' && part !== '..' && !/[:*?"<>|\p{Cc}]|[. ]$/u.test(part) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:[. ]|$)/i.test(part))
    ? clean : undefined
}

async function directFetch(value: string, target: string, limit: number, signal?: AbortSignal) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('火山结果下载地址无效')
  const timeout = AbortSignal.timeout(15 * 60_000)
  const response = await fetch(url, { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  if (!response.ok || !response.body) throw new Error('火山结果下载失败，请在有效期内重试')
  const contentLength = response.headers.get('content-length')
  const announced = contentLength === null ? undefined : Number(contentLength)
  if (announced !== undefined && (!Number.isSafeInteger(announced) || announced < 1 || announced > limit)) {
    await response.body.cancel()
    throw new Error('火山结果大小异常')
  }
  const body = response.body
  let size = 0
  await pipeline(async function* () {
    for await (const bytes of body) {
      size += bytes.length
      if (size > limit) throw new Error('火山结果超过下载上限')
      yield bytes
    }
  }, createWriteStream(target, { flags: 'wx' }))
  if (size === 0 || announced !== undefined && size !== announced) throw new Error('火山结果下载不完整')
}

async function isJSON(file: string) {
  const source = createReadStream(file)
  const content = source.pipe(createGunzip())
  try {
    for await (const chunk of content) return Buffer.from(chunk).subarray(0, 512).toString('utf8').trimStart().startsWith('{')
  } finally {
    source.destroy()
  }
  return false
}

/** Keep a self-contained local package, including the receipt without the temporary download URLs. */
export async function downloadMediaKitArchive(grant: MediaKitGrant, destination: string, maxBytes: number, signal?: AbortSignal) {
  if (grant.method !== 'GET' || !Number.isFinite(Date.parse(grant.expires_at)) ||
    grant.receipt?.provider !== 'volc' || typeof grant.receipt.task_id !== 'string') throw new Error('火山结果凭证无效')
  if (Date.parse(grant.expires_at) <= Date.now()) throw new Error('火山解析结果已过期，请重新处理该分集')
  const raw = destination + '.download'
  const contents = destination + '.entries'
  const files = new Set<string>()
  const names = new Set<string>()
  try {
    await directFetch(grant.url, raw, maxBytes, signal)
    await mkdir(contents)
    if (await isJSON(raw)) {
      let size = 0
      await pipeline(createReadStream(raw), createGunzip(), async function* (source) {
        for await (const bytes of source) {
          size += bytes.length
          if (size > jsonLimit) throw new Error('火山剧本 JSON 超过上限')
          yield bytes
        }
      }, createWriteStream(path.join(contents, 'result.json'), { flags: 'wx' }))
      files.add('result.json')
    } else {
      let expanded = 0
      let invalid = false
      await extract({ cwd: contents, file: raw, strict: true, filter: (original, entry) => {
        if (!('type' in entry) || entry.type === 'Directory') return false
        const name = dramaEntryName(original)
        expanded += entry.size
        if (!name || entry.type !== 'File' && entry.type !== 'OldFile' || name.toLowerCase() === receiptName ||
          expanded > maxBytes || files.size >= 20_000 || names.has(name.toLowerCase()) ||
          name === 'result.json' && entry.size > jsonLimit || name === 'script.md' && entry.size > scriptLimit) {
          invalid = true
          return false
        }
        files.add(name)
        names.add(name.toLowerCase())
        return true
      } })
      if (invalid || !files.has('result.json')) throw new Error('火山压缩包包含无效条目或缺少剧本 JSON')
    }
    signal?.throwIfAborted()
    const data = await readFile(path.join(contents, 'result.json'), 'utf8')
    const clean = data.replace(/^\uFEFF/, '')
    const structured: unknown = JSON.parse(clean)
    if (!structured || typeof structured !== 'object' || Array.isArray(structured)) throw new Error('火山剧本 JSON 无效')
    if (clean !== data) await writeFile(path.join(contents, 'result.json'), clean)
    if (grant.script_url && !files.has('script.md')) {
      await directFetch(grant.script_url, path.join(contents, 'script.md'), scriptLimit, signal)
      files.add('script.md')
    }
    await writeFile(path.join(contents, receiptName), JSON.stringify(grant.receipt), { flag: 'wx' })
    await create({ cwd: contents, file: destination, gzip: true, strict: true }, [receiptName, ...files])
    if ((await lstat(destination)).size > maxBytes) throw new Error('火山本地归档超过大小上限')
  } catch (error) {
    await rm(destination, { force: true })
    throw error
  } finally {
    await Promise.all([rm(raw, { force: true }), rm(contents, { recursive: true, force: true })])
  }
}
