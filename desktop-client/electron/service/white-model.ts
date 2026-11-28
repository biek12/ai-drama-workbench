import { execFile, spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { WhiteModelMode } from '../../shared/storyboard-workflow'
import { decodeVideo, mediaTool, probeVideo } from './production-media'
import { runWhiteModelAgent, type WhiteModelEvidence, type WhiteModelPlan, type WhiteModelVisionInput } from './white-model-agent'

const run = promisify(execFile)
export const whiteModelFiles = ['white-model.mp4', 'scene.blend', '分镜方案.md', '提示词.md', '关键帧对照.png'] as const

function localPlan(evidence: WhiteModelEvidence): WhiteModelPlan {
  const hips = evidence.samples.flatMap(({ pose, t, camera }) => {
    if (!pose || pose[23]![3] < .45 || pose[24]![3] < .45) return []
    return [{ t, x: (pose[23]![0] + pose[24]![0]) / 2 - camera[0] }]
  })
  const first = hips[0]
  const last = hips.at(-1)
  const left = hips.reduce((minimum, point) => Math.min(minimum, point.x), Infinity)
  const right = hips.reduce((maximum, point) => Math.max(maximum, point.x), -Infinity)
  const delta = last && first ? last.x - first.x : 0
  const displacement = !first || first === last ? '人物走位待校对'
    : right - left < .06 ? '画面中未检测到明显横向位移'
      : Math.abs(delta) < .06 ? '画面中可见横向往返移动' : delta > 0 ? '主体相对背景向画面右侧移动' : '主体相对背景向画面左侧移动'
  const marker = first && hips.find(({ x }) => Math.abs(x - first.x) >= .06)
  const actions = marker ? [{ at: marker.t, label: '检测到明显的横向位移' }] : []
  return { camera: evidence.motion, cameraMode: 'estimated', blocking: displacement, actions, uncertainties: [] }
}

async function runBlender(executable: string, script: string, directory: string, signal: AbortSignal) {
  // Blender writes progress per frame. Redirect it so long physical shots cannot fill execFile's output buffer.
  const process = spawn(executable, ['--background', '--factory-startup', '--disable-autoexec', '--offline-mode',
    '--python-exit-code', '1', '--python', script, '--', path.join(directory, 'plan.json'), directory],
  { windowsHide: true, signal: AbortSignal.any([signal, AbortSignal.timeout(60 * 60_000)]), stdio: ['ignore', 'pipe', 'pipe'] })
  const log = path.join(directory, 'blender.log')
  const finished = new Promise<void>((resolve, reject) => {
    process.once('error', reject)
    process.once('close', (code) => code === 0 ? resolve() : reject(new Error('Blender 白模渲染失败')))
  })
  process.stderr?.resume()
  const results = await Promise.allSettled([finished, pipeline(process.stdout, createWriteStream(log))])
  signal.throwIfAborted()
  if (results.some(({ status }) => status === 'rejected')) {
    const lines = (await readFile(log, 'utf8').catch(() => '')).trim().split(/\r?\n/).slice(-6).join(' ').slice(-700)
    throw new Error('Blender 白模渲染失败' + (lines ? '：' + lines : ''))
  }
}

async function createComparison(source: string, video: string, folder: string, evidence: WhiteModelEvidence, seconds: number, signal: AbortSignal) {
  const samples = evidence.samples
  const inputs = [0, .5, 1].flatMap((part) => {
    const at = Math.max(0, samples[Math.round(part * (samples.length - 1))]!.t - .004)
    return ['-ss', at.toFixed(3), '-i', source, '-ss', Math.min(Math.max(0, seconds - .04), at).toFixed(3), '-i', video]
  })
  const scale = '[%d:v]scale=320:240:force_original_aspect_ratio=decrease,pad=320:240:(ow-iw)/2:(oh-ih)/2,setsar=1[v%d]'
  const panels = Array.from({ length: 6 }, (_, index) => scale.replace('%d', String(index)).replace('%d', String(index)))
  const graph = [...panels, '[v0][v1]hstack[top]', '[v2][v3]hstack[mid]', '[v4][v5]hstack[bottom]', '[top][mid][bottom]vstack=inputs=3[out]'].join(';')
  await mediaTool('ffmpeg', ['-nostdin', '-v', 'error', '-filter_complex_threads', '1', ...inputs,
    '-filter_complex', graph, '-map', '[out]', '-frames:v', '1', '-c:v', 'png', '-threads', '1',
    '-y', path.join(folder, whiteModelFiles[4])], 120_000, { signal })
}

export async function generateWhiteModel(
  runtime: { python: string; blender: string; resources: string; model: string },
  source: string, directory: string, duration: number, mode: WhiteModelMode, signal: AbortSignal,
  vision?: (input: WhiteModelVisionInput) => Promise<Buffer | undefined>,
) {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('原片镜头时长无效')
  await mkdir(path.join(directory, 'frames'), { recursive: true })
  try {
    const evidencePath = path.join(directory, 'evidence.json')
    await run(runtime.python, ['-X', 'utf8', path.join(runtime.resources, 'white-model-analysis.py'), source,
      String(duration), runtime.model, evidencePath], { windowsHide: true, signal, timeout: 25 * 60_000, maxBuffer: 3 * 1024 * 1024 })
    const evidence = JSON.parse(await readFile(evidencePath, 'utf8')) as WhiteModelEvidence
    const plan = mode === 'ai' ? await runWhiteModelAgent(runtime.resources, evidence, vision!, signal) : localPlan(evidence)
    const warnings = [...new Set([...evidence.warnings, ...plan.uncertainties])]
    await writeFile(path.join(directory, 'plan.json'), JSON.stringify({ evidence, plan }))
    await runBlender(runtime.blender, path.join(runtime.resources, 'white-model-render.py'), directory, signal)
    const video = path.join(directory, whiteModelFiles[0])
    await mediaTool('ffmpeg', ['-nostdin', '-v', 'error', '-framerate', '25', '-start_number', '1', '-i',
      path.join(directory, 'frames', 'frame-%04d.png'), '-an', '-c:v', 'libx264', '-preset', 'fast',
      '-threads', '2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', video], 600_000, { signal })
    const [probe, sourceProbe, blend] = await Promise.all([
      probeVideo(video, signal), probeVideo(source, signal), stat(path.join(directory, whiteModelFiles[1])),
    ])
    if (Math.abs(probe.seconds - duration) > .041 || !blend.isFile() || !blend.size) throw new Error('白模视频时长或 Blender 工程验证失败')
    await decodeVideo(video, true, signal)
    const observations = [...plan.actions.map(({ at, label }) => '- ' + at.toFixed(2) + ' 秒 · ' + label),
      ...warnings.map((item) => '- 待校对 · ' + item)].join('\n')
    const comparisonDuration = Math.min(duration, sourceProbe.seconds, probe.seconds)
    await Promise.all([
      createComparison(source, video, directory, evidence, comparisonDuration, signal),
      writeFile(path.join(directory, whiteModelFiles[2]), [
        '# 白模分镜方案', '', '处理方式 · ' + (mode === 'ai' ? 'AI Agent 辅助处理' : '本地算法处理'),
        '时长 · ' + duration.toFixed(3) + ' 秒', '相机 · ' + plan.camera, '走位 · ' + plan.blocking,
        '静态背景跟踪覆盖 · ' + Math.round(evidence.backgroundCoverage * 100) + '%',
        '人物检测覆盖 · ' + Math.round(evidence.poseCoverage * 100) + '%', '',
        observations, '', '关键帧对照每行左侧为原片，右侧为白模。', '',
      ].join('\n'), 'utf8'),
      writeFile(path.join(directory, whiteModelFiles[3]), [
        '# 视频生成提示词', '', '将白模视频用作空间、动作节奏和镜头运动的参考。',
        '保持参考画幅、人物在画面中的相对位置和移动方向。按目标角色和场景设定替换灰白几何体。',
        '相机 · ' + plan.camera, '走位 · ' + plan.blocking, observations, '',
        ...(probe.seconds < 2 ? ['MAGI-2 交接 · 此镜头短于 2 秒，可与相邻白模拼成参考视频并记录时间偏移，或使用关键帧。']
          : probe.seconds > 30 ? ['MAGI-2 交接 · 此镜头超过 30 秒，可按动作边界派生参考片段。'] : []),
      ].join('\n'), 'utf8'),
    ])
    if (!(await stat(path.join(directory, whiteModelFiles[4]))).size) throw new Error('关键帧对照生成失败')
    await rm(path.join(directory, 'frames'), { recursive: true, force: true })
    return { warnings, camera: plan.camera, blocking: plan.blocking }
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}
