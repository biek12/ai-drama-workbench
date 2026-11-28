import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { app } from 'electron'
import { scriptRuntimeDirectory } from './script-runtime'

const run = promisify(execFile)
const blenderVersion = '4.5.17'
const blenderFolder = 'blender-' + blenderVersion + '-windows-x64'
const blenderUrl = 'https://download.blender.org/release/Blender4.5/' + blenderFolder + '.zip'
const blenderSha256 = '282b9bfc14065d6341c0d70d83992f80bde09d99e0099bff260c94bbec93803d'
const blenderSize = 398351060
let installing: Promise<void> | undefined

export function whiteModelResources() {
  return path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'build'), 'extraResources')
}

function blenderDirectory() {
  return path.join(app.getPath('userData'), 'white-model-runtime', blenderFolder)
}

export function whiteModelStatus() {
  const runtime = scriptRuntimeDirectory()
  const pathToBlender = path.join(blenderDirectory(), 'blender.exe')
  return {
    supported: !!runtime,
    analyzer: !!runtime && ['python/python.exe', 'models/pose_landmarker_lite.task'].every((file) => existsSync(path.join(runtime, file))),
    blender: existsSync(pathToBlender),
    installing: !!installing,
    version: blenderVersion,
  }
}

export function whiteModelRuntime() {
  const status = whiteModelStatus()
  if (!status.supported || !status.analyzer) throw new Error('此版本缺少白模本地分析组件，请使用完整的 Windows x64 安装包')
  if (!status.blender) throw new Error('请先下载或导入白模所需的 Blender 运行组件')
  const runtime = scriptRuntimeDirectory()!
  return { python: path.join(runtime, 'python', 'python.exe'), model: path.join(runtime, 'models', 'pose_landmarker_lite.task'),
    blender: path.join(blenderDirectory(), 'blender.exe'), resources: whiteModelResources() }
}

async function fileHash(file: string) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(file)) digest.update(chunk)
  return digest.digest('hex')
}

async function unpackBlender(parent: string, archive?: string) {
  await mkdir(parent, { recursive: true })
  const staging = await mkdtemp(path.join(parent, '.install-'))
  try {
    const zip = path.join(staging, 'blender.zip')
    if (archive) {
      if ((await stat(archive)).size !== blenderSize) throw new Error('请选择 App 所示版本的 Blender 官方 Windows x64 ZIP')
      await pipeline(createReadStream(archive), createWriteStream(zip, { flags: 'wx' }))
    } else {
      const signal = AbortSignal.timeout(15 * 60_000)
      const response = await fetch(blenderUrl, { redirect: 'error', signal })
      if (!response.ok || !response.body || Number(response.headers.get('content-length')) > blenderSize) throw new Error('Blender 下载失败，请重试或导入官方 ZIP')
      let bytes = 0
      await pipeline(Readable.fromWeb(response.body as ReadableStream<Uint8Array>), async function* (input) {
        for await (const chunk of input) {
          bytes += chunk.length
          if (bytes > blenderSize) throw new Error('Blender 下载大小异常')
          yield chunk
        }
      }, createWriteStream(zip, { flags: 'wx' }), { signal })
    }
    if ((await stat(zip)).size !== blenderSize || await fileHash(zip) !== blenderSha256) throw new Error('Blender ZIP 校验失败，请重新下载官方文件')
    await run(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', staging],
      { windowsHide: true, timeout: 180_000, maxBuffer: 512_000 })
    const extracted = path.join(staging, blenderFolder)
    const { stdout } = await run(path.join(extracted, 'blender.exe'), ['--version'], { windowsHide: true, timeout: 30_000 })
    if (!stdout.startsWith('Blender ' + blenderVersion)) throw new Error('Blender 运行组件无法启动')
    await rename(extracted, blenderDirectory())
  } finally {
    await rm(staging, { force: true, recursive: true }).catch(() => undefined)
  }
}

export async function installWhiteModelBlender(archive?: string) {
  if (!scriptRuntimeDirectory()) throw new Error('白模生成目前支持 Windows x64')
  if (whiteModelStatus().blender) return whiteModelStatus()
  installing ??= unpackBlender(path.dirname(blenderDirectory()), archive).finally(() => { installing = undefined })
  await installing
  return whiteModelStatus()
}
