import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { copyFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import Module, { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import ts from 'typescript'

assert.equal(process.platform, 'win32')
assert.equal(process.arch, 'x64')
const require = createRequire(import.meta.url)
const exec = promisify(execFile)
const project = fileURLToPath(new URL('..', import.meta.url))
const resources = path.resolve(process.argv[2] ?? path.join(project, 'out', 'win-unpacked', 'resources'))
const runtime = path.join(resources, 'extraResources', 'script-runtime')
const python = path.join(runtime, 'python', 'python.exe')
const ffmpeg = path.join(runtime, 'media', 'ffmpeg.exe')
const fixture = await mkdtemp(path.join(os.tmpdir(), 'drama-script-install-check-'))
const sourceFile = (name) => path.join(fixture, name)
const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
process.resourcesPath = resources
for (const name of Object.keys(process.env)) {
  if (/^(?:path|pythons?.*|drama_(?:script|whisper|ffmpeg|ffprobe).*|cuda_path.*|cuda_visible_devices)$/i.test(name)) delete process.env[name]
}
process.env.Path = system32
process.env.HF_HUB_OFFLINE = '1'
process.env.HF_HOME = sourceFile('empty-model-cache')

const rows = new Map()
const quotes = new Map()
let returnReversedScenes = false
const electron = { app: { isPackaged: true, getPath: () => fixture } }
const stubs = {
  electron,
  './media-ipc': { resolveStoryboardEpisode: async ({ episode }) => sourceFile(episode) },
  './drama-library-store': { getLibraryDrama: () => ({ directory: fixture, drama: { name: '录音验收', outputTitle: '', available: true } }) },
  './license-session': { licensing: { currentLicenseID: () => 'script-runtime-test' } },
  './personal-asset-store': { projectAssetDirections: () => '' },
  './settings-store': {
    database: () => ({
      exec() {},
      prepare(sql) {
        return {
          get(id) { return sql.startsWith('SELECT value FROM storyboard_workflow') && rows.has(id) ? { value: rows.get(id) } : undefined },
          run(id, _drama, value) { if (sql.startsWith('INSERT INTO storyboard_workflow')) rows.set(id, value) },
        }
      },
    }),
  },
  './cloud': { CloudError: class extends Error {} },
  './material-cloud': {
    createMaterialQuote: async (kind, _title, _duration, assets, input) => {
      assert.equal(kind, 'storyboard', '测试素材不应上传音轨')
      const taskId = randomUUID()
      quotes.set(taskId, { assets, input })
      return { taskId, quoteId: randomUUID(), amount: 100, expiresAt: new Date(Date.now() + 60_000).toISOString() }
    },
    submitMaterialQuote: async ({ taskId }) => taskId,
    readMaterialJob: async (id) => {
      const { assets, input } = quotes.get(id)
      if (input.timestamps) {
        assert.equal(assets.length, 5)
        const location = input.timestamps[0] < 4 ? '家中' : '排练室'
        return artifact({ shots: [{ location, description: '可见动作', views: ['起幅', '', '', '落幅'] }] })
      }
      const original = JSON.parse(input.instruction.split('原剧场次：').at(-1))
      assert.ok(original.every(({ text }) => text.includes('镜头')))
      const scenes = original.map(({ scene }) => ({ scene, script: '改编场次 ' + scene, changes: '调整表达' }))
      return artifact({ scenes: returnReversedScenes ? scenes.reverse() : scenes, continuity: '保持人物关系' })
    },
  },
}

function artifact(data) { return { state: 'succeeded', artifact: Buffer.from(JSON.stringify(data)) } }
const originalLoad = Module._load
const originalTS = Module._extensions['.ts']
Module._load = function (name, parent, isMain) {
  return Object.hasOwn(stubs, name) ? stubs[name] : originalLoad.call(this, name, parent, isMain)
}
Module._extensions['.ts'] = (module, filename) => {
  const source = readFileSync(filename, 'utf8')
  const options = { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }
  module._compile(ts.transpileModule(source, options).outputText, filename)
}

async function createFixtures() {
  const wav = sourceFile('speech.wav')
  const powershell = path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Speech
    $speaker = [System.Speech.Synthesis.SpeechSynthesizer]::new()
    $voice = $speaker.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq 'zh' -and $_.Enabled } | Select-Object -First 1
    if (!$voice) { throw 'The smoke test requires a Chinese Windows speech voice.' }
    $speaker.SelectVoice($voice.VoiceInfo.Name)
    $speaker.SetOutputToWaveFile($env:DRAMA_TEST_WAV)
    $speaker.Speak('你好，今天我们开始排练。请把蓝色的门打开。')
    $speaker.Dispose()
  `
  await exec(powershell, ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { env: { ...process.env, DRAMA_TEST_WAV: wav }, windowsHide: true })
  const make = (...args) => exec(ffmpeg, ['-nostdin', '-v', 'error', ...args], { windowsHide: true })
  await make('-f', 'lavfi', '-i', 'color=black:s=360x640:r=25:d=2', '-f', 'lavfi', '-i', 'color=white:s=360x640:r=25:d=2',
    '-f', 'lavfi', '-i', 'color=red:s=360x640:r=25:d=4', '-i', wav,
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]', '-map', '[v]', '-map', '3:a:0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', sourceFile('audio.mp4'))
  await make('-i', sourceFile('audio.mp4'), '-map', '0:v', '-c', 'copy', sourceFile('sidecar.mp4'))
  await copyFile(sourceFile('sidecar.mp4'), sourceFile('silent.mp4'))
  const srt = '1\n00:00:01,800 --> 00:00:02,800\n跨镜台词\n\n2\n00:00:04,200 --> 00:00:04,900\n排练室对白\n'
  await writeFile(sourceFile('sidecar.srt'), srt)
  await make('-i', sourceFile('sidecar.mp4'), '-i', sourceFile('sidecar.srt'), '-map', '0:v', '-map', '1:0',
    '-c:v', 'copy', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=zho', sourceFile('embedded.mp4'))
  const render = `
import os, sys
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
font = ImageFont.truetype(str(Path(os.environ['WINDIR']) / 'Fonts' / 'msyh.ttc'), 38)
video = cv2.VideoWriter(sys.argv[1], cv2.VideoWriter_fourcc(*'mp4v'), 25, (540, 960))
assert video.isOpened()
for index in range(75):
    frame = Image.new('RGB', (540, 960), 'black')
    if 10 <= index < 61:
        ImageDraw.Draw(frame).text((270, 790), '你好，我们开始吧', fill='white', anchor='mm', font=font)
    video.write(cv2.cvtColor(np.array(frame), cv2.COLOR_RGB2BGR))
video.release()
  `
  await exec(python, ['-X', 'utf8', '-c', render, sourceFile('ocr.mp4')], { windowsHide: true })
  await make('-i', sourceFile('ocr.mp4'), '-f', 'lavfi', '-i', 'color=black:s=540x960:r=25:d=10',
    '-itsoffset', '5', '-i', wav,
    '-filter_complex', '[0:v]format=yuv420p[a];[1:v]format=yuv420p[b];[a][b]concat=n=2:v=1:a=0[v]',
    '-map', '[v]', '-map', '2:a:0', '-c:v', 'libx264', '-c:a', 'aac', sourceFile('mixed.mp4'))
}

try {
  const { mediaTool } = require(path.join(project, 'electron/service/production-media.ts'))
  const { recognizeLocalDialogue } = require(path.join(project, 'electron/service/script-recognition.ts'))
  const { startStoryboardWorkflow, readStoryboardWorkflow, controlStoryboardWorkflow } =
    require(path.join(project, 'electron/service/storyboard-workflow.ts'))
  const selection = (episode) => ({ dramaId: 'package-verification', outputId: 'original', episode })
  const preview = (file) => file
  async function settled(input, state) {
    for (let attempt = 0; attempt < 300; attempt++) {
      const value = await readStoryboardWorkflow(input, preview)
      if (value && !['running', 'pausing'].includes(value.state)) {
        assert.equal(value.state, state, value.error)
        return value
      }
      await delay(250)
    }
    throw new Error('Workflow timed out: ' + input.episode)
  }
  async function start(input, through = 'script') {
    await startStoryboardWorkflow({ ...input, style: 'source', budget: 10_000, through }, preview)
    return settled(input, through === 'script' ? 'paused' : returnReversedScenes ? 'failed' : 'done')
  }

  const ffprobe = await mediaTool('ffprobe', ['-version'])
  assert.match(ffprobe.stdout.toString(), /ffprobe version 8\.1\.2/)
  const libraries = `
import ctypes, sys
from pathlib import Path
from ctypes import wintypes
import ctranslate2
import onnxruntime
kernel = ctypes.WinDLL('kernel32')
kernel.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
kernel.GetModuleHandleW.restype = wintypes.HMODULE
kernel.GetModuleFileNameW.argtypes = [wintypes.HMODULE, wintypes.LPWSTR, wintypes.DWORD]
for dll in ('msvcp140.dll', 'msvcp140_1.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'):
    handle = kernel.GetModuleHandleW(dll)
    value = ctypes.create_unicode_buffer(32768)
    assert handle and kernel.GetModuleFileNameW(handle, value, len(value)), dll
    assert Path(value.value).resolve().parent == Path(sys.executable).resolve().parent, value.value
  `
  await exec(python, ['-X', 'utf8', '-c', libraries], { windowsHide: true })
  console.log('Bundled Visual C++ DLLs loaded from the application directory: passed')
  await createFixtures()
  const audioInput = selection('audio.mp4')
  const audioTime = performance.now()
  const audio = await start(audioInput)
  assert.equal(audio.reverseScript.dialogueSource.speechDevice, 'cuda')
  assert.match(audio.script, /GPU/)
  assert.match(audio.script, /开始排练/)
  assert.match(audio.script, /蓝色的门打开/)
  assert.equal(audio.reverseScript.sourceHash, createHash('sha256').update(await readFile(sourceFile(audioInput.episode))).digest('hex'))
  assert.deepEqual(audio.shots.map(({ beginSeconds }) => Math.round(beginSeconds * 1000)), [0, 2000, 4000])
  console.log('GPU + source cuts + reverse script:', ((performance.now() - audioTime) / 1000).toFixed(1) + ' s')

  process.env.CUDA_VISIBLE_DEVICES = '-1'
  try {
    const cpu = await recognizeLocalDialogue(sourceFile('audio.mp4'), 8_000, true, () => false)
    assert.equal(cpu.speechDevice, 'cpu')
    assert.match(cpu.speech.map(({ text }) => text).join(''), /蓝色的门打开/)
    console.log('CPU fallback: passed')
  } finally { delete process.env.CUDA_VISIBLE_DEVICES }

  const ocr = await start(selection('ocr.mp4'))
  assert.equal(ocr.reverseScript.dialogueSource.kind, 'ocr')
  assert.match(ocr.script, /我们开始吧/)
  assert.ok(ocr.reverseScript.cues[0].startMs < ocr.reverseScript.cues[0].endMs)
  console.log('Burned-in Chinese subtitles: passed')

  const mixed = await start(selection('mixed.mp4'))
  assert.equal(mixed.reverseScript.dialogueSource.kind, 'mixed')
  assert.equal(mixed.reverseScript.dialogueSource.speechDevice, 'cuda')
  const hardCaption = mixed.reverseScript.cues.find(({ kind }) => kind === 'ocr')
  const spoken = mixed.reverseScript.cues.find(({ kind }) => kind === 'local_speech')
  assert.match(hardCaption?.text ?? '', /我们开始吧/)
  assert.match(spoken?.text ?? '', /蓝色的门打开/)
  assert.ok(spoken.startMs >= 4_700)
  const silent = await start(selection('silent.mp4'))
  assert.equal(silent.reverseScript.dialogueSource.kind, 'unavailable')
  assert.deepEqual(silent.reverseScript.cues, [])
  console.log('Mixed OCR/ASR with accurate audio offset and silent video: passed')

  const sidecar = await start(selection('sidecar.mp4'))
  assert.equal(sidecar.reverseScript.dialogueSource.kind, 'sidecar')
  assert.equal(sidecar.reverseScript.cues[0].shotIds.length, 2)
  assert.equal(sidecar.reverseScript.cues[0].primaryShotId, sidecar.shots[1].id)
  const embedded = await start(selection('embedded.mp4'))
  assert.equal(embedded.reverseScript.dialogueSource.kind, 'embedded')
  assert.match(embedded.script, /跨镜台词/)
  console.log('Sidecar and embedded subtitles + cross-cut evidence: passed')

  returnReversedScenes = true
  const failure = await start(audioInput, 'adaptation')
  assert.match(failure.error, /场次不对应/)
  returnReversedScenes = false
  await controlStoryboardWorkflow({ ...audioInput, through: 'adaptation', action: 'retry' }, preview)
  const adapted = await settled(audioInput, 'done')
  assert.equal(adapted.pipeline.adaptation, '第 1 场\n改编场次 1\n\n第 2 场\n改编场次 2')
  assert.equal(adapted.pipeline.adaptationSource.changes.length, 2)
  console.log('Scene adaptation order validation and retry, using mock cloud: passed')
} finally {
  Module._load = originalLoad
  if (originalTS) Module._extensions['.ts'] = originalTS
  else delete Module._extensions['.ts']
  const parent = await realpath(os.tmpdir())
  const target = await realpath(fixture)
  if (path.dirname(target) === parent && path.basename(target).startsWith('drama-script-install-check-')) {
    await rm(target, { recursive: true, force: true })
  }
}
