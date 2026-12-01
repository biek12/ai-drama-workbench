import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import Module, { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import ts from 'typescript'
import { create as packTar } from 'tar'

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
let returnReversedShots = false
let directorIssue = ''
const electron = { app: { isPackaged: true, getPath: () => fixture } }
const stubs = {
  electron,
  './media-ipc': { resolveStoryboardEpisode: async ({ episode }) => sourceFile(episode) },
  './drama-library-store': { getLibraryDrama: () => ({ directory: fixture, drama: { name: '录音验收', outputTitle: '', available: true } }) },
  './license-session': { licensing: { currentLicenseID: () => 'script-runtime-test' } },
  './personal-asset-store': { projectAssetDirections: () => '' },
  './settings-store': {
    getStoryboardConcurrency: () => 1,
    database: () => ({
      exec() {},
      prepare(sql) {
        return {
          get(id) { return sql.startsWith('SELECT value FROM storyboard_workflow') && rows.has(id) ? { value: rows.get(id) } : undefined },
          all(scope) {
            return [...rows.values()].map((value) => ({ value, workflow: JSON.parse(value) }))
              .filter(({ workflow }) => sql.includes("'$.license'")
                ? workflow.license === scope && ['queued', 'running', 'pausing'].includes(workflow.state) : workflow.dramaId === scope)
          },
          run(id, _drama, value) { if (sql.startsWith('INSERT INTO storyboard_workflow')) rows.set(id, value) },
        }
      },
    }),
  },
  './cloud': { CloudError: class extends Error {} },
  './material-cloud': {
    createMaterialQuote: async (kind, _title, _duration, assets, input) => {
      assert.ok(kind === 'storyboard' || kind === 'drama_analysis', '测试素材不应上传音轨')
      if (kind === 'drama_analysis') {
        assert.equal(assets.length, 1)
        assert.equal(assets[0].purpose, 'source_video')
        const bytes = await readFile(assets[0].file)
        assert.equal(assets[0].size, bytes.length)
        assert.equal(assets[0].sha256, createHash('sha256').update(bytes).digest('hex'))
        assert.ok(input.provider === 'aliyun' || input.provider === 'volc')
      }
      const taskId = randomUUID()
      quotes.set(taskId, { assets, input, kind })
      return { taskId, quoteId: randomUUID(), amount: 100, expiresAt: new Date(Date.now() + 60_000).toISOString() }
    },
    submitMaterialQuote: async ({ taskId }) => taskId,
    readMaterialJob: async (id, _download, _maxBytes, _license, destination) => {
      const { assets, input, kind } = quotes.get(id)
      if (kind === 'drama_analysis') {
        await copyFile(sourceFile(input.provider + '.tar.gz'), destination)
        return { state: 'succeeded', savedFile: destination, settledAmount: 75 }
      }
      if (input.timestamps) {
        assert.equal(assets.length, 5)
        const location = input.timestamps[0] < 4 ? '家中' : '排练室'
        const characters = input.timestamps[0] < 4
          ? [{ id: 'person-a', name: '来客', appearance: '短发', wardrobe: '蓝色外套', frame: 1 }]
          : [{ id: 'person-b', name: '导演', appearance: '戴眼镜', wardrobe: '黑色外套', frame: 0 }]
        return artifact({ shots: [{ location, description: '可见动作', camera: '固定', views: ['起幅', '', '', '落幅'], characters }] })
      }
      const original = JSON.parse(input.instruction.match(/^(?:逐镜原片证据|原片证据)：(\[.*\])$/m)[1])
      const writing = input.instruction.startsWith('你是编剧')
      if (writing) return artifact({ rows: original.map(({ shotId }) => ({ shotId, beat: '保留动作' })), continuity: '保持人物关系' })
      const directed = original.map(({ shotId, startMs, endMs }, index) => ({
        shotId, description: '改写原片动作', camera: '固定', dialogue: '改编对白', prompt: '保留原构图和人物',
        actionIndex: Math.min(1, original[index].actions.length - 1),
        issue: index === 0 ? directorIssue : '', durationMs: endMs - startMs,
      }))
      return artifact({ rows: returnReversedShots ? directed.reverse() : directed })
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
  const { StoryboardRunner } = require(path.join(project, 'electron/service/storyboard-runner.ts'))
  const { newStoryboardWorkflow, workflowInProgress } = require(path.join(project, 'shared/storyboard-workflow.ts'))
  const { startStoryboardWorkflow, readStoryboardWorkflow, controlStoryboardWorkflow, savePhysicalCuts, saveAdaptationReview, restoreStoryboardQueue } =
    require(path.join(project, 'electron/service/storyboard-workflow.ts'))
  const selection = (episode) => ({ dramaId: 'package-verification', outputId: 'original', episode })
  const preview = (file) => file
  async function settled(input, state) {
    for (let attempt = 0; attempt < 300; attempt++) {
      const value = await readStoryboardWorkflow(input, preview)
      if (value && !workflowInProgress(value.state)) {
        assert.equal(value.state, state, value.error)
        return value
      }
      await delay(250)
    }
    throw new Error('Workflow timed out: ' + input.episode)
  }
  async function start(input, through = 'script', options = {}) {
    if (through === 'script' && !(await readStoryboardWorkflow(input, preview))?.physicalCuts?.confirmed) {
      const priorQuotes = quotes.size
      await startStoryboardWorkflow({ ...input, style: 'source', budget: 0, through: 'cuts' }, preview)
      const result = await settled(input, 'done')
      assert.equal(quotes.size, priorQuotes)
      assert.ok(result.shots.every(({ sourceClip }) => !!sourceClip))
      savePhysicalCuts({ ...input, revision: result.revision }, preview)
    }
    await startStoryboardWorkflow({ ...input, style: 'source', budget: 10_000, through, ...options }, preview)
    return settled(input, through === 'script' ? 'paused' : returnReversedShots ? 'failed' : 'done')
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

  const scheduled = new Map()
  const starts = []
  const tick = () => new Promise(setImmediate)
  const queue = new StoryboardRunner(() => undefined, (_stage, value) => new Promise((resolve, reject) => {
    starts.push(value.id)
    scheduled.set(value.id, { resolve, reject })
  }))
  const localJob = (episode, dramaId) => {
    const value = newStoryboardWorkflow({ ...selection(episode), dramaId }, episode, 'source', 0)
    value.through = 'cuts'
    value.stages[0].state = 'done'
    return value
  }
  const [first, second, third] = [localJob('first', 'drama-1'), localJob('second', 'drama-2'), localJob('third', 'drama-1')]
  queue.start(first)
  queue.start(second)
  queue.start(third)
  assert.equal(queue.start({ ...second }), second)
  await tick()
  assert.deepEqual(starts, ['first'])
  assert.deepEqual([queue.position(second.id), queue.position(third.id)], [1, 2])
  queue.pause(second)
  assert.equal(second.state, 'paused')
  queue.start(second)
  assert.deepEqual([queue.position(third.id), queue.position(second.id)], [1, 2])
  queue.setConcurrency(2)
  await tick()
  assert.deepEqual(starts, ['first', 'third'])
  queue.setConcurrency(1)
  scheduled.get(first.id).reject(new Error('simulated failure'))
  await tick()
  assert.equal(first.state, 'failed')
  assert.equal(second.state, 'queued')
  scheduled.get(third.id).resolve()
  await tick()
  assert.deepEqual(starts, ['first', 'third', 'second'])
  scheduled.get(second.id).resolve()
  await tick()
  assert.equal(second.state, 'done')
  console.log('Global FIFO, queue pause and rejoin, duplicate submission, live concurrency and failed-slot release: passed')

  let finishRemote
  const awaitingRemote = new Promise((resolve) => { finishRemote = resolve })
  const parked = new StoryboardRunner(() => undefined, async (_stage, value) => {
    if (value.id === 'remote') await parked.waitForRemote(value, () => awaitingRemote)
  })
  parked.setConcurrency(1)
  const remote = localJob('remote', 'cloud')
  const follow = localJob('follow', 'cloud')
  parked.start(remote)
  await tick()
  parked.start(follow)
  await tick()
  assert.equal(remote.state, 'running')
  assert.equal(follow.state, 'done', 'waiting on a remote task must release local capacity')
  finishRemote()
  await tick()
  assert.equal(remote.state, 'done')

  const recovered = [
    { state: 'queued', order: 30, dramaId: 'recovery-2' },
    { state: 'pausing', order: 15, dramaId: 'recovery-2' },
    { state: 'queued', order: 20, dramaId: 'recovery-3' },
    { state: 'running', order: 10, dramaId: 'recovery-1' },
  ].map(({ state, order, dramaId }) => ({ ...selection(`recovery-${order}.mp4`), state, order, dramaId }))
  for (const { state, order, dramaId, outputId, episode } of recovered) {
    await copyFile(sourceFile('sidecar.mp4'), sourceFile(episode))
    const license = 'script-runtime-test'
    const id = createHash('sha256').update(JSON.stringify([license, dramaId, outputId, episode])).digest('hex')
    rows.set(id, JSON.stringify({ ...newStoryboardWorkflow({ dramaId, outputId, episode }, id, 'source', 0),
      through: 'cuts', state, queueOrder: order, license, analyzed: [], cloud: {}, images: {} }))
  }
  restoreStoryboardQueue()
  assert.equal((await readStoryboardWorkflow(recovered[3], preview)).state, 'running')
  assert.equal((await readStoryboardWorkflow(recovered[2], preview)).queuePosition, 1)
  assert.equal((await readStoryboardWorkflow(recovered[0], preview)).queuePosition, 2)
  assert.equal((await readStoryboardWorkflow(recovered[1], preview)).state, 'paused')
  await settled(recovered[0], 'done')
  assert.equal((await readStoryboardWorkflow(recovered[2], preview)).state, 'done')
  console.log('Persisted queue recovery across projects, using bundled FFmpeg: passed')

  const camera = { Angle: '平视', Height: '平角', Direction: '侧面', LensFocalLength: '标准', ShotSize: '近景', Movement: '推镜' }
  const visual = { BackgroundBlur: '虚化', ColorTone: '暖色', Style: '写实', Lighting: '柔光' }
  const volc = {
    Plot: '寻找排练室钥匙', Videos: [{ Vid: 'vid-1', Index: 0, Width: 360, Height: 640, DurationInMillis: 8000, Size: 10,
      StoreUri: 'provider-store', Plot: '单集剧情', SpeechAudioFile: 'speech.mp3', BackgroundAudioFile: 'bg.mp3' }],
    People: [{ Id: 'p1', Name: '来客', Names: ['小客', { Type: '昵称', Language: '中文', Name: '小朋友' }], Looks: '短发', Desc: '来排练的人', Gender: '女', Age: '青年',
      RealName: '演员甲', Position: '靠左', Expression: '惊讶', MicroExpression: '皱眉', Action: '伸手' }],
    Scenes: [{ Id: 0, Start: 0, End: 1, Title: '门口', StartTime: 0, EndTime: 4000, Desc: '走廊', Plot: '寻找钥匙',
      Segments: [[0, 2000], [2000, 4000]].map(([Start, End], Id) => ({ Id, Vid: 'vid-1', Start, End, StartInVideo: Start,
        EndInVideo: End, Plot: Id ? '她握住钥匙' : '来客靠近门口', AudioDesc: '脚步声', Camera: camera, Visual: visual,
        FramePath: Id ? 'scene_frames/000/0002.jpg' : 'scene_frames/000/0001.jpg',
        ...(Id ? { People: [{ Id: 'p1', Name: '来客' }, { Id: 'unknown', Name: '路人' }] } : {}) })) },
    { Id: 1, Title: '排练室', StartTime: 4000, EndTime: 8000, Segments: [{ Id: 2, Start: 4000, End: 8000,
      Plot: '来客的脚步声从门外远去', People: null, FramePath: 'scene_frames/000/0003.jpg' }] }],
    Dialogues: [{ Id: 4, Start: '00:00:01.800', End: '00:00:02.800', StartInVideoMillis: 1800, EndInVideoMillis: 2800,
      StartInMillis: 1800, EndInMillis: 2800, SegStart: 0, SegEnd: 1, VideoIndex: 0, Vid: 'vid-1',
      Content: '钥匙找到了', People: '来客', PeopleId: 'p1', Emotion: '惊喜', EmotionId: 'happy', Second: '', VoiceDesc: '轻声',
      HasOnlyToneWords: null }],
    FutureField: { additional: [1, null, false] },
  }
  const aliyun = {
    task_id: 'ali-test', storyboard: { clips: [
      { clip_idx: 0, time_range: [0, 2], vl_description: '走近桌子', scene_ids: [1], vl_status: 'ok', lines: [] },
      { clip_idx: 1, time_range: [2, 4], vl_description: '翻开剧本', scene_ids: [1], vl_status: 'ok', lines: [
        { rel_start: .25, rel_end: 1.8, source_text: '翻开剧本', translated_text: 'Open the script' },
      ] },
      { clip_idx: 2, time_range: [4, 8], scene_ids: [1], vl_status: 'failed', vl_error: '画面理解缺失', lines: [] },
    ] }, assets: { scenes: [{ scene_id: 1, location: '书房', description: '有书柜的房间' }], visual_assets: [
      { asset_id: 'prop-1', name: '剧本', states: [{ description: '蓝色封皮', time_range: ['2.0-8.0'] }] },
    ] },
  }
  for (const [provider, data] of Object.entries({ volc, aliyun })) {
    await copyFile(sourceFile('sidecar.mp4'), sourceFile(provider + '.mp4'))
    const content = sourceFile(provider + '-fixture')
    await mkdir(content)
    await writeFile(path.join(content, 'result.json'), JSON.stringify(data))
    const warning = { code: 'missing_source_field', scope: '/Scenes/0', field: 'location', message: '地点缺失' }
    await writeFile(path.join(content, '_workbench_receipt.json'), JSON.stringify({ provider, task_id: 'volc-test', result: { script_warnings: [warning] } }))
    const entries = ['result.json', '_workbench_receipt.json']
    if (provider === 'volc') {
      for (const [name, contents] of Object.entries({ 'faces/来客/12.jpg': 'portrait', 'scene_frames/000/0001.jpg': 'scene',
        'scene_frames/000/0002.jpg': 'second shot', 'scene_frames/000/0003.jpg': 'second scene',
        'script.md': '# 火山 Markdown', 'speech.mp3': 'speech', 'bg.mp3': 'background' })) {
        await mkdir(path.dirname(path.join(content, name)), { recursive: true })
        await writeFile(path.join(content, name), contents)
        entries.push(name)
      }
    }
    await packTar({ cwd: content, gzip: true, file: sourceFile(provider + '.tar.gz') }, entries)
    const input = selection(provider + '.mp4')
    const priorQuotes = quotes.size
    const cloud = await start(input, 'script', { analysisMode: provider, ...(provider === 'volc' ? { scriptFormat: { instructions: '按集分组' } } : {}) })
    assert.equal([...quotes.values()].slice(priorQuotes).filter(({ kind }) => kind === 'drama_analysis').length, 1)
    assert.equal(quotes.size, priorQuotes + (provider === 'volc' ? 1 : 2), '缺少画面描述时仅分析未覆盖镜头')
    assert.equal(cloud.reserved, provider === 'volc' ? 75 : 175)
    assert.equal(cloud.dramaAnalysis.provider, provider)
    assert.equal(cloud.reverseScript.dialogueSource.kind, 'drama_analysis')
    assert.deepEqual(cloud.shots.map(({ beginSeconds }) => beginSeconds), [0, 2, 4])
    if (provider === 'volc') {
      assert.match(cloud.script, /寻找排练室钥匙/)
      assert.match(cloud.script, /来客 · 惊喜：钥匙找到了/)
      assert.equal(cloud.reverseScript.cues[0].shotIds.length, 2)
      assert.equal(cloud.reverseScript.cues[0].evidence.voice, '轻声')
      assert.equal(cloud.dramaAnalysis.scenes[0].segments[0].camera.lens, '标准')
      assert.equal(cloud.dramaAnalysis.people[0].microExpression, '皱眉')
      assert.deepEqual(cloud.dramaAnalysis.people[0].aliases, ['小客', '小朋友'])
      assert.deepEqual(cloud.dramaAnalysis.scenes.flatMap(({ segments }) => segments.map(({ characterIds }) => characterIds)), [['p1'], ['p1'], []])
      assert.equal(await readFile(cloud.shots[1].dramaEvidence.image, 'utf8'), 'second shot')
      assert.equal(await readFile(cloud.dramaAnalysis.scenes[1].images[0], 'utf8'), 'second scene')
      assert.equal(cloud.dramaAnalysis.warnings[0].field, 'location')
      assert.equal(await readFile(cloud.characters[0].reference, 'utf8'), 'portrait')
      assert.equal(await readFile(cloud.dramaAnalysis.videos[0].speech, 'utf8'), 'speech')
      const packageRoot = path.dirname(path.dirname(path.dirname(cloud.characters[0].reference)))
      assert.deepEqual(JSON.parse(await readFile(path.join(packageRoot, 'result.json'), 'utf8')), data)
      assert.equal(await readFile(path.join(packageRoot, 'script.md'), 'utf8'), '# 火山 Markdown')
    } else {
      assert.equal(cloud.reverseScript.cues[0].startMs, 2250)
      assert.equal(cloud.reverseScript.cues[0].evidence.translated, 'Open the script')
      assert.equal(cloud.dramaAnalysis.props[0].description, '蓝色封皮')
      assert.ok(cloud.dramaAnalysis.warnings.some(({ message }) => message === '画面理解缺失'))
      assert.equal(cloud.shots.at(-1).description, '可见动作')
    }
    const adaptation = await start(input, 'adaptation')
    assert.deepEqual(adaptation.pipeline.boards.map(({ id }) => id), cloud.shots.map(({ id }) => id))
    if (provider === 'volc') {
      assert.equal(await readFile(adaptation.pipeline.assets.find(({ kind }) => kind === '人物').sourceImage, 'utf8'), 'portrait')
      assert.equal(await readFile(adaptation.pipeline.assets.find(({ kind }) => kind === '场景').sourceImage, 'utf8'), 'scene')
      const beforeRecut = quotes.size
      savePhysicalCuts({ ...input, revision: adaptation.revision, cuts: [2100, 4000] }, preview)
      const recut = await settled(input, 'done')
      savePhysicalCuts({ ...input, revision: recut.revision }, preview)
      const remapped = await start(input)
      assert.equal(quotes.size, beforeRecut, '同原片重新切镜应复用解析档案')
      assert.equal(remapped.shots[1].beginSeconds, 2.1)
      assert.equal(remapped.dramaAnalysis.taskId, cloud.dramaAnalysis.taskId)
    } else {
      assert.ok(adaptation.pipeline.boards[1].assets.includes('剧本'))
      assert.ok(adaptation.pipeline.assets.some(({ kind, name }) => kind === '道具' && name === '剧本'))
    }
  }
  console.log('Cloud drama archive, native fields, shot alignment, asset handoff and recut reuse with mock cloud: passed')

  // Exercise the real Electron transfer client with a private, versioned object-store grant.
  const transferAsset = sourceFile('volc.mp4')
  const transferVideo = await readFile(transferAsset)
  const transferArchive = await readFile(sourceFile('volc.tar.gz'))
  const transferHash = (value) => createHash('sha256').update(value).digest('hex')
  const [taskId, episodeId, assetId, quoteId, jobId] = Array.from({ length: 5 }, () => randomUUID())
  const transferRoutes = []
  const storageOrigin = 'https://objects.example.test'
  let localGrant = false
  let directGrant = false
  stubs['./production-cloud'] = { productionRequest: (_license, route, input) => {
    transferRoutes.push(route)
    switch (route) {
      case 'tasks':
        assert.equal(input.episodes[0].input_fingerprint, transferHash(transferVideo))
        return { task_id: taskId, episodes: [{ episode_id: episodeId }] }
      case 'uploads':
        assert.deepEqual(input, { task_id: taskId, purpose: 'source_video', content_type: 'video/mp4', sha256: transferHash(transferVideo),
          size_bytes: transferVideo.length, consented: true })
        return { asset_id: assetId }
      case 'uploads/' + assetId + '/transfer-grants':
        return { url: localGrant ? 'https://api.example.test/api/v1/file-transfer?token=fake' : storageOrigin + '/source?X-Amz-Signature=fixture',
          method: 'PUT', size_bytes: transferVideo.length, headers: { 'content-type': ['video/mp4'] } }
      case 'uploads/' + assetId + '/completion':
        assert.equal(input.sha256, transferHash(transferVideo))
        return {}
      case 'tasks/' + taskId + '/ai-quotes':
        assert.deepEqual(input.asset_ids, [assetId])
        return { quote_id: quoteId, amount: 75, unit: 'cny_micros', expires_at: new Date(Date.now() + 60000).toISOString() }
      case 'tasks/' + taskId:
        return { revision: 1 }
      case 'tasks/' + taskId + '/cancellations':
        return {}
      case 'ai-jobs/' + jobId:
        return { state: 'succeeded', settled_amount: 75, unit: 'cny_micros' }
      case 'ai-job-statuses':
        return input.job_ids.map((id) => ({ job_id: id, state: 'succeeded', settled_amount: 75, unit: 'cny_micros' }))
      case 'artifacts/' + jobId + '/download-grants':
        if (directGrant) return { delivery: 'mediakit', url: 'https://results.example.test/archive', method: 'GET',
          expires_at: new Date(Date.now() + 60_000).toISOString(), receipt: { provider: 'volc', task_id: 'direct-fixture' } }
        return { url: storageOrigin + '/archive?versionId=fixture&X-Amz-Signature=fixture',
          method: 'GET', size_bytes: transferArchive.length, sha256: transferHash(transferArchive) }
      default:
        throw new Error('Unexpected transfer API ' + route)
    }
  } }
  const fetchTransfers = []
  const fetchBeforeTransfer = globalThis.fetch
  globalThis.fetch = async (target, options) => {
    assert.equal(target.origin, storageOrigin)
    fetchTransfers.push(target.pathname)
    if (target.pathname === '/source') {
      assert.equal(options.method, 'PUT')
      const response = new Response(options.body)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), transferVideo)
      return new Response(null, { status: 200 })
    }
    return new Response(transferArchive)
  }
  try {
    const { createMaterialQuote, readMaterialJob } = require(path.join(project, 'electron/service/material-cloud.ts'))
    const sourceAsset = { file: transferAsset, size: transferVideo.length, sha256: transferHash(transferVideo), mime: 'video/mp4', purpose: 'source_video' }
    const quote = await createMaterialQuote('drama_analysis', '测试剧集', 8, [sourceAsset], { provider: 'volc' }, 'script-runtime-test')
    assert.equal(quote.quoteId, quoteId)
    const destination = sourceFile('transfer-result.tar.gz')
    const result = await readMaterialJob(jobId, true, 1024 ** 3, 'script-runtime-test', destination)
    assert.equal(result.savedFile, destination)
    assert.deepEqual(await readFile(destination), transferArchive)
    localGrant = true
    await assert.rejects(createMaterialQuote('drama_analysis', '代理拒绝测试', 8, [sourceAsset], { provider: 'volc' }, 'script-runtime-test'), /直传私有对象存储/)
    assert.deepEqual(fetchTransfers, ['/source', '/archive'])
    directGrant = true
    // A provider archive has no Workbench receipt before the desktop downloads it.
    const vendorPackage = sourceFile('volc-provider.tar.gz')
    await packTar({ cwd: sourceFile('volc-fixture'), gzip: true, file: vendorPackage }, ['result.json', 'script.md'])
    const providerBytes = await readFile(vendorPackage)
    globalThis.fetch = async (target) => {
      assert.equal(target.origin, 'https://results.example.test')
      fetchTransfers.push('mediakit')
      return new Response(providerBytes)
    }
    const directFile = sourceFile('direct-result.tar.gz')
    assert.equal((await readMaterialJob(jobId, true, 1024 ** 3, 'script-runtime-test', directFile)).savedFile, directFile)
    const { list: listTar } = await import('tar')
    const packaged = []
    await listTar({ file: directFile, onReadEntry: ({ path }) => packaged.push(path) })
    assert.deepEqual(packaged, ['_workbench_receipt.json', 'result.json', 'script.md'])
    assert.deepEqual(fetchTransfers, ['/source', '/archive', 'mediakit'])
    const beforeBatch = transferRoutes.length
    await Promise.all(Array.from({ length: 50 }, () => readMaterialJob(randomUUID(), false, 1024, 'script-runtime-test', 'unused')))
    assert.deepEqual(transferRoutes.slice(beforeBatch), ['ai-job-statuses'])
    assert.ok(transferRoutes.indexOf('uploads/' + assetId + '/completion') < transferRoutes.indexOf('tasks/' + taskId + '/ai-quotes'))
    console.log('Desktop streams upload and verified archive through signed object-store URLs: passed')
  } finally {
    globalThis.fetch = fetchBeforeTransfer
    delete stubs['./production-cloud']
  }

  const audioInput = selection('audio.mp4')
  const audioTime = performance.now()
  const audio = await start(audioInput)
  assert.equal(audio.reverseScript.dialogueSource.speechDevice, 'cuda')
  assert.match(audio.script, /GPU/)
  assert.match(audio.script, /开始排练/)
  assert.match(audio.script, /蓝色的门打开/)
  assert.equal(audio.reverseScript.sourceHash, createHash('sha256').update(await readFile(sourceFile(audioInput.episode))).digest('hex'))
  assert.deepEqual(audio.shots.map(({ beginSeconds }) => Math.round(beginSeconds * 1000)), [0, 2000, 4000])
  assert.equal(audio.characters.length, 2)
  assert.deepEqual(audio.shots[0].characters, audio.shots[1].characters)
  assert.deepEqual(audio.shots.map(({ characterEvidence }) => characterEvidence[0].frame), [1, 1, 0])
  const { probeVideo } = require(path.join(project, 'electron/service/production-media.ts'))
  for (const shot of audio.shots) {
    const info = await probeVideo(shot.sourceClip)
    assert.ok(info.audio)
    assert.ok(Math.abs(info.seconds - (shot.endSeconds - shot.beginSeconds)) <= .04)
  }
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
  assert.equal(sidecar.physicalCuts.subtitles[0].text, '跨镜台词')
  const embedded = await start(selection('embedded.mp4'))
  assert.equal(embedded.reverseScript.dialogueSource.kind, 'embedded')
  assert.match(embedded.script, /跨镜台词/)
  console.log('Sidecar and embedded subtitles + cross-cut evidence: passed')

  returnReversedShots = true
  directorIssue = '草稿动作需要审核'
  const failure = await start(audioInput, 'adaptation')
  assert.match(failure.error, /未关联、乱序或超出原片/)
  returnReversedShots = false
  await controlStoryboardWorkflow({ ...audioInput, through: 'adaptation', action: 'retry' }, preview)
  const adapted = await settled(audioInput, 'done')
  assert.equal(adapted.pipeline.boards.length, audio.shots.length)
  assert.deepEqual(adapted.pipeline.boards.map(({ source }) => source.shotId), audio.shots.map(({ id }) => id))
  assert.equal(adapted.pipeline.boards[0].source.actions[1], '[00:00:00.240] 起幅')
  const edits = adapted.pipeline.boards.map(({ edit }) => ({ ...edit }))
  assert.throws(() => saveAdaptationReview({ ...audioInput, revision: adapted.revision, rows: edits, confirm: true }, preview), /画面支撑缺口/)
  await assert.rejects(startStoryboardWorkflow({ ...audioInput, style: 'source', budget: 10_000, through: 'artwork' }, preview), /审核并确认/)
  directorIssue = ''
  edits[0].description = '人工修改稿'
  saveAdaptationReview({ ...audioInput, revision: adapted.revision, rows: edits, confirm: false, feedback: '保持原动作' }, preview)
  const refined = await settled(audioInput, 'done')
  assert.equal(refined.pipeline.adaptationReview.round, 2)
  const reviewedEdits = refined.pipeline.boards.map(({ edit }) => ({ ...edit }))
  assert.throws(() => saveAdaptationReview({ ...audioInput, revision: refined.revision, rows: reviewedEdits, confirm: false, feedback: '再次改写' }, preview), /一次/)
  reviewedEdits[0].dialogue = '人工审核台词'
  const approved = saveAdaptationReview({ ...audioInput, revision: refined.revision, rows: reviewedEdits, confirm: true }, preview)
  assert.ok(approved.pipeline.adaptationReview.confirmed)
  assert.match(approved.pipeline.adaptation, /人工审核台词/)
  assert.equal(approved.stages.find(({ key }) => key === 'boards').state, 'done')
  console.log('Shot-anchored adaptation, rejection, feedback limit and human confirmation, using mock cloud: passed')

  assert.throws(() => savePhysicalCuts({ ...audioInput, revision: refined.revision, cuts: [4000] }, preview), /结果已更新/)
  savePhysicalCuts({ ...audioInput, revision: approved.revision, cuts: [2100, 4000] }, preview)
  const recut = await settled(audioInput, 'done')
  assert.deepEqual(recut.shots.map(({ beginSeconds }) => beginSeconds), [0, 2.1, 4])
  assert.equal(recut.shots.at(-1).id, audio.shots.at(-1).id)
  assert.ok(!recut.physicalCuts.confirmed && !recut.pipeline.adaptation && !recut.script)
  console.log('Physical recut and downstream invalidation: passed')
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
