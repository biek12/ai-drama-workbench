import { rm } from 'node:fs/promises'
import path from 'node:path'
import type { Preferences } from '../../shared/settings'
import { mediaTool } from './production-media'

type VideoPreferences = Pick<Preferences, 'videoDecoding' | 'videoEncoding'>
type VideoFormat = { width: number; height: number; fps: number; crf: number }
type RenderOptions = VideoFormat & { sources: string[]; output: string; timeout: number; signal: AbortSignal; cwd?: string; requireHardwareEncoding?: boolean }

const encoders = {
  h264_nvenc: 'NVIDIA NVENC',
  h264_qsv: 'Intel Quick Sync',
  h264_amf: 'AMD AMF',
  h264_videotoolbox: 'Apple VideoToolbox',
} as const

type HardwareEncoder = keyof typeof encoders
const decoderFormats = { cuda: 'cuda', d3d11va: 'd3d11', videotoolbox: 'videotoolbox_vld', vaapi: 'vaapi' } as const
type HardwareDecoder = keyof typeof decoderFormats

function encoderArguments(encoder: HardwareEncoder | undefined, { width, height, fps, crf }: VideoFormat): string[] {
  switch (encoder) {
    case 'h264_nvenc':
      return ['-c:v', encoder, '-preset', 'p4', '-rc', 'vbr', '-cq', String(crf + 4), '-b:v', '0', '-pix_fmt', 'yuv420p']
    case 'h264_qsv':
      return ['-c:v', encoder, '-preset', 'veryfast', '-global_quality', String(crf + 3), '-pix_fmt', 'nv12']
    case 'h264_amf':
      return ['-c:v', encoder, '-quality', 'balanced', '-rc', 'cqp', '-qp_i', String(crf + 2), '-qp_p', String(crf + 4),
        '-qp_b', String(crf + 6), '-pix_fmt', 'nv12']
    case 'h264_videotoolbox':
      return ['-c:v', encoder, '-allow_sw', '0', '-b:v', String(Math.max(500_000, Math.round(width * height * fps * 0.1))), '-pix_fmt', 'nv12']
    default:
      return ['-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', String(crf), '-pix_fmt', 'yuv420p']
  }
}

function failureDetail(error: unknown): string {
  if (!(error instanceof Error)) return 'FFmpeg 未返回详细信息'
  const cause = error.cause
  if (cause && typeof cause === 'object' && 'stderr' in cause) {
    const firstLine = String(cause.stderr).trim().split(/\r?\n/)[0]
    if (firstLine) return firstLine.replace(/^\[[^\]]+\]\s*/, '').slice(0, 160)
  }
  return error.message.slice(0, 160)
}

async function detectEncoder(signal: AbortSignal): Promise<{ encoder?: HardwareEncoder; reason?: string }> {
  const candidates: HardwareEncoder[] = process.platform === 'darwin' ? ['h264_videotoolbox'] :
    ['h264_nvenc', 'h264_qsv', 'h264_amf']
  const reasons: string[] = []
  for (const encoder of candidates) {
    signal.throwIfAborted()
    try {
      await mediaTool('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-f', 'lavfi', '-i', 'color=s=320x240:r=30',
        '-frames:v', '1', '-an', ...encoderArguments(encoder, { width: 320, height: 240, fps: 30, crf: 20 }), '-f', 'null', '-'],
      5_000, { signal })
      return { encoder }
    } catch (error) {
      signal.throwIfAborted()
      reasons.push(`${encoders[encoder]}：${failureDetail(error)}`)
    }
  }
  return { reason: reasons.join('；') }
}

async function detectDecoder(file: string, encoder: HardwareEncoder | undefined, signal: AbortSignal):
  Promise<{ decoder?: HardwareDecoder; reason?: string }> {
  const native = process.platform === 'win32' ? 'd3d11va' : 'vaapi'
  const candidates: HardwareDecoder[] = process.platform === 'darwin' ? ['videotoolbox'] :
    encoder === 'h264_nvenc' ? ['cuda', native] : [native, 'cuda']
  const reasons: string[] = []
  for (const decoder of candidates) {
    signal.throwIfAborted()
    const format = decoderFormats[decoder]
    try {
      const { stderr } = await mediaTool('ffmpeg', ['-nostdin', '-hide_banner', '-nostats', '-v', 'info', '-xerror',
        '-hwaccel', decoder, '-hwaccel_output_format', format, '-i', file,
        '-map', '0:V:0', '-an', '-vf', 'showinfo=checksum=0', '-frames:v', '1', '-f', 'null', '-'], 10_000, { signal })
      // FFmpeg can silently return software frames for unsupported video formats.
      const actualFormat = stderr.toString('utf8').match(/\[Parsed_showinfo_\d+[^\r\n]*\bfmt:(\w+)/)?.[1]
      if (actualFormat === format) return { decoder }
      reasons.push(`${decoder} 未返回硬件帧`)
    } catch (error) {
      signal.throwIfAborted()
      reasons.push(`${decoder}：${failureDetail(error)}`)
    }
  }
  return { reason: reasons.join('；') }
}

export function createVideoProcessor(preferences: VideoPreferences, batchSignal: AbortSignal) {
  let detection: ReturnType<typeof detectEncoder> | undefined
  const decoding = new Map<string, ReturnType<typeof detectDecoder>>()

  return {
    async render<T>(buildArguments: (input: (file: string) => string[], encoding: string[]) => string[], options: RenderOptions,
      validate: () => Promise<T>): Promise<{ data: T; notes: string[] }> {
      const { cwd, output, signal, timeout, requireHardwareEncoding } = options
      signal.throwIfAborted()
      const detected = preferences.videoEncoding === 'hardware' || requireHardwareEncoding ? await (detection ??= detectEncoder(batchSignal)) : undefined
      const encoder = detected?.encoder
      if (requireHardwareEncoding && !encoder) throw new Error('没有可用的 GPU 视频编码器' + (detected?.reason ? '：' + detected.reason : ''))
      const decoders = new Map<string, HardwareDecoder>()
      const notes: string[] = []
      if (detected?.reason) notes.push(`硬件编码不可用，已回退 CPU（${detected.reason}）`)
      if (preferences.videoDecoding === 'hardware') {
        for (const file of new Set(options.sources)) {
          signal.throwIfAborted()
          let probe = decoding.get(file)
          if (!probe) {
            probe = detectDecoder(file, encoder, batchSignal)
            decoding.set(file, probe)
          }
          const result = await probe
          if (result.decoder) decoders.set(file, result.decoder)
          else notes.push(`${path.basename(file)} 硬件解码已回退 CPU（${result.reason}）`)
        }
      }
      const useDecoders = decoders.size > 0
      const attempts = [{ useDecoders, encoder }]
      if (useDecoders && encoder) attempts.push({ useDecoders: false, encoder })
      if (!requireHardwareEncoding) {
        if (useDecoders && encoder) attempts.push({ useDecoders, encoder: undefined })
        if (useDecoders || encoder) attempts.push({ useDecoders: false, encoder: undefined })
      }

      let firstFailure: string | undefined
      for (const [index, attempt] of attempts.entries()) {
        signal.throwIfAborted()
        try {
          // Keep decoded frames in system memory for the existing software filters.
          const input = (file: string) => {
            const decoder = attempt.useDecoders ? decoders.get(file) : undefined
            return decoder ? ['-hwaccel', decoder] : []
          }
          await mediaTool('ffmpeg', [...buildArguments(input, encoderArguments(attempt.encoder, options)), '-n', output],
            timeout, { cwd, signal })
          const data = await validate()
          if (useDecoders && !attempt.useDecoders) notes.push(`硬件解码已回退 CPU（${firstFailure}）`)
          if (encoder && !attempt.encoder) notes.push(`硬件编码已回退 CPU（${firstFailure}）`)
          if (attempt.useDecoders) notes.push(`硬件解码（${[...new Set(decoders.values())].join('、')}）`)
          if (attempt.encoder) notes.push(`硬件编码（${encoders[attempt.encoder]}）`)
          return { data, notes }
        } catch (error) {
          signal.throwIfAborted()
          if (index === attempts.length - 1) {
            if (requireHardwareEncoding) throw new Error(`GPU 编码（${encoders[encoder!]}）失败：${failureDetail(error)}`, { cause: error })
            const hardwareIssue = firstFailure ?? detected?.reason
            if (!hardwareIssue || !(error instanceof Error)) throw error
            throw new Error(`${error.message}（硬件处理：${hardwareIssue}）`, { cause: error })
          }
          firstFailure ??= failureDetail(error)
          // FFmpeg refuses to overwrite a partial file on the next attempt.
          await rm(output, { force: true })
        }
      }
      throw new Error('未能完成视频处理')
    },
  }
}

export type VideoProcessor = ReturnType<typeof createVideoProcessor>
