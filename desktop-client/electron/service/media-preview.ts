import { randomUUID } from 'node:crypto'
import { open, realpath } from 'node:fs/promises'
import { Readable } from 'node:stream'
import path from 'node:path'
import type { BrowserWindow } from 'electron'

export const mediaPreviewScheme = 'workbench-video'

const videoTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'],
  ['.mp3', 'audio/mpeg'], ['.wav', 'audio/wav'], ['.m4a', 'audio/mp4'],
  ['.mp4', 'video/mp4'], ['.m4v', 'video/mp4'], ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'], ['.mkv', 'video/x-matroska'],
  ['.avi', 'video/x-msvideo'], ['.wmv', 'video/x-ms-wmv'], ['.flv', 'video/x-flv'], ['.ts', 'video/mp2t'],
])

function byteRange(range: string, size: number): [number, number] | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range)
  if (!match || (!match[1] && !match[2])) return
  if (!match[1]) {
    const suffix = Number(match[2])
    if (Number.isSafeInteger(suffix) && suffix > 0) return [Math.max(0, size - suffix), size - 1]
    return
  }
  const start = Number(match[1])
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end) return [start, end]
}

export function registerMediaPreview(window: BrowserWindow) {
  const { protocol } = window.webContents.session
  const files = new Map<string, string>()
  const tokens = new Map<string, string>()
  protocol.handle(mediaPreviewScheme, async (request) => {
    const url = new URL(request.url)
    const file = url.hostname === 'episode' && files.get(url.pathname.slice(1))
    if (!file || !['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 404 })
    if (await realpath(file).catch(() => undefined) !== file) return new Response(null, { status: 404 })
    const handle = await open(file, 'r').catch(() => undefined)
    if (!handle) return new Response(null, { status: 404 })
    let streaming = false
    try {
      const info = await handle.stat()
      if (!info.isFile() || !info.size) return new Response(null, { status: 404 })
      const rangeHeader = request.headers.get('range')
      const range = rangeHeader && byteRange(rangeHeader, info.size)
      if (rangeHeader && !range) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${info.size}` } })
      }
      const [start, end] = range || [0, info.size - 1]
      const headers = new Headers({
        'Content-Type': videoTypes.get(path.extname(file).toLowerCase()) ?? 'application/octet-stream',
        'Content-Length': String(end - start + 1),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      })
      if (range) headers.set('Content-Range', `bytes ${start}-${end}/${info.size}`)
      const status = range ? 206 : 200
      if (request.method === 'HEAD') return new Response(null, { status, headers })
      const stream = handle.createReadStream({ start, end })
      streaming = true
      return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers })
    } finally {
      if (!streaming) await handle.close()
    }
  })
  window.once('closed', () => {
    files.clear()
    tokens.clear()
    protocol.unhandle(mediaPreviewScheme)
  })
  return (file: string) => {
    const token = tokens.get(file) ?? randomUUID()
    tokens.set(file, token)
    files.delete(token)
    files.set(token, file)
    if (files.size > 8192) {
      const oldest = files.keys().next().value!
      tokens.delete(files.get(oldest)!)
      files.delete(oldest)
    }
    return `${mediaPreviewScheme}://episode/${token}`
  }
}
