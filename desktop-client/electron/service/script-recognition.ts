import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { app } from 'electron'
import type { DialogueKind, TimedDialogue } from '../../shared/storyboard-workflow'
import { mediaTool } from './production-media'
import { scriptRuntimeDirectory } from './script-runtime'

const run = promisify(execFile)
let recognitionQueue: Promise<unknown> = Promise.resolve()

export function recognizeLocalDialogue(file: string, durationMs: number, audio: boolean, pausing: () => boolean) {
  const job = recognitionQueue.then(async () => {
    const result = { ocr: [] as TimedDialogue[], speech: [] as TimedDialogue[], issues: [] as string[],
      speechDevice: undefined as 'cuda' | 'cpu' | undefined }
    if (pausing()) return result
    const signal = new AbortController()
    const checkPause = setInterval(() => { if (pausing()) signal.abort() }, 350)
    try {
      const root = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'build')
      const helper = path.join(root, 'extraResources', 'script_recognition.py')
      const runtime = scriptRuntimeDirectory()
      const bundledPython = runtime && path.join(runtime, 'python', 'python.exe')
      const bundledModel = runtime && path.join(runtime, 'models', 'whisper-small')
      const python = process.env.DRAMA_SCRIPT_PYTHON?.trim() || (bundledPython && existsSync(bundledPython) ? bundledPython : 'python')
      const model = process.env.DRAMA_WHISPER_MODEL?.trim() || (bundledModel && existsSync(path.join(bundledModel, 'model.bin')) ? bundledModel : undefined)
      const timeout = Math.max(120_000, Math.min(1_200_000, durationMs * 4))
      async function recognize(mode: 'ocr' | 'asr', kind: DialogueKind, source: string) {
        const { stdout } = await run(python, ['-X', 'utf8', helper, mode, source], {
          timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', signal: signal.signal,
          env: model ? { ...process.env, DRAMA_WHISPER_MODEL: model } : process.env,
        })
        const output = JSON.parse(stdout) as { cues?: TimedDialogue[]; device?: 'cuda' | 'cpu' }
        if (!Array.isArray(output?.cues)) throw new Error('本机识别没有返回有效的对白')
        if (mode === 'asr' && (output.device === 'cuda' || output.device === 'cpu')) result.speechDevice = output.device
        return output.cues.flatMap((cue) => {
          if (!cue || !Number.isSafeInteger(cue.startMs) || !Number.isSafeInteger(cue.endMs) ||
            cue.startMs < 0 || cue.endMs <= cue.startMs || cue.startMs >= durationMs ||
            typeof cue.text !== 'string' || !cue.text.trim()) return []
          return [{ startMs: cue.startMs, endMs: Math.min(cue.endMs, durationMs), text: cue.text.trim(), kind }]
        })
      }
      try { result.ocr = await recognize('ocr', 'ocr', file) }
      catch { if (!pausing()) result.issues.push('画面识别未完成') }
      if (audio && !pausing()) {
        const directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-script-audio-'))
        try {
          const speech = path.join(directory, 'speech.wav')
          await mediaTool('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-map', '0:a:0',
            '-af', 'aresample=async=1:first_pts=0', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', speech],
          300_000, { signal: signal.signal })
          result.speech = await recognize('asr', 'local_speech', speech)
        } catch { if (!pausing()) result.issues.push('本地音频识别未完成') }
        finally { await rm(directory, { recursive: true, force: true }).catch(() => undefined) }
      }
      return result
    } finally {
      clearInterval(checkPause)
    }
  })
  recognitionQueue = job.catch(() => undefined)
  return job
}
