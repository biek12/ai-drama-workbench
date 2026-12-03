import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { scriptRuntimeDirectory } from './script-runtime'

const run = promisify(execFile)

export async function mediaTool(name: 'ffmpeg' | 'ffprobe', args: string[], timeout = 30_000, options?: { cwd?: string; signal?: AbortSignal }) {
  const runtime = scriptRuntimeDirectory()
  const bundled = runtime && path.join(runtime, 'media', name + '.exe')
  const configured = name === 'ffmpeg' ? process.env.DRAMA_FFMPEG_PATH : process.env.DRAMA_FFPROBE_PATH
  const executable = configured?.trim() || (bundled && existsSync(bundled) ? bundled : name)
  try {
    return await run(executable, args, { ...options, windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer' })
  } catch (cause) {
    if (options?.signal?.aborted) throw options.signal.reason
    if (typeof cause === 'object' && cause && 'code' in cause && cause.code === 'ENOENT') {
      throw new Error(`找不到 ${name}，请安装 FFmpeg 并将程序目录加入 PATH`, { cause })
    }
    const stderr = cause && typeof cause === 'object' && 'stderr' in cause ? String(cause.stderr).trim().split(/\r?\n/).slice(-3).join(' ') : ''
    throw new Error(`${name} 处理视频失败${stderr ? '：' + stderr.slice(-500) : ''}`, { cause })
  }
}

interface Stream {
  codec_type?: string
  codec_name?: string
  duration?: string
  width?: number
  height?: number
  avg_frame_rate?: string
  sample_aspect_ratio?: string
  disposition?: { attached_pic?: number }
  side_data_list?: { rotation?: number }[]
}

export async function probeVideo(file: string, signal?: AbortSignal) {
  const { stdout } = await mediaTool('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], 30_000, { signal })
  const data = JSON.parse(stdout.toString('utf8')) as { streams?: Stream[]; format?: { duration?: string } }
  const video = data.streams?.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic)
  const seconds = Number(video?.duration) || Number(data.format?.duration)
  if (!video?.width || !video.height || !Number.isFinite(seconds) || seconds <= 0 || seconds > 86_400) {
    throw new Error('视频缺少可用的画面、尺寸或时长')
  }
  const rotated = Math.abs(video.side_data_list?.find(({ rotation }) => rotation !== undefined)?.rotation ?? 0) % 180 === 90
  const [frames = 0, interval = 0] = (video.avg_frame_rate ?? '').split('/').map(Number)
  const [horizontal = 0, vertical = 0] = (video.sample_aspect_ratio ?? '').split(':').map(Number)
  const averageFps = frames > 0 && interval > 0 ? frames / interval : undefined
  return {
    seconds, width: rotated ? video.height : video.width, height: rotated ? video.width : video.height,
    fps: averageFps ?? 30, averageFps,
    displayAspect: horizontal > 0 && vertical > 0
      ? rotated ? [video.height * vertical, video.width * horizontal] as const : [video.width * horizontal, video.height * vertical] as const
      : undefined,
    codec: video.codec_name, audio: data.streams?.some((stream) => stream.codec_type === 'audio') ?? false,
  }
}

export async function fileDigest(file: string, signal?: AbortSignal) {
  const before = await lstat(file)
  if (!before.isFile() || !before.size) throw new Error('文件不存在、为空或已被替换')
  const hash = createHash('sha256')
  for await (const block of createReadStream(file, { signal })) hash.update(block as Buffer)
  const after = await lstat(file)
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino || !after.isFile()) {
    throw new Error('处理期间文件已变化，请重新扫描')
  }
  return { bytes: after.size, sha256: hash.digest('hex'), mtimeMs: after.mtimeMs, ino: after.ino }
}

export async function extractSpeechTrack(file: string, destination: string, signal?: AbortSignal) {
  await mediaTool('ffmpeg', ['-v', 'error', '-xerror', '-nostdin', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '16000',
    '-c:a', 'libmp3lame', '-b:a', '48k', destination], 300_000, { signal })
}

export async function decodeVideo(file: string, complete = false, signal?: AbortSignal) {
  await mediaTool('ffmpeg', [
    '-nostdin', '-v', 'error', '-xerror', '-threads', '2', '-i', file, '-map', '0:V:0',
    ...(complete ? ['-map', '0:a:0?'] : ['-frames:v', '1']), '-f', 'null', '-',
  ], complete ? 300_000 : 30_000, { signal })
}
