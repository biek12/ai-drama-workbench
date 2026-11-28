import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import Module, { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import ts from 'typescript'

assert.equal(process.platform, 'win32')
assert.equal(process.arch, 'x64')
assert.ok(process.argv[2], 'Usage: npm run test:white-model -- <official Blender ZIP> [sample video] [packaged resources directory]')
const fixture = await mkdtemp(path.join(os.tmpdir(), 'drama-white-model-check-'))
const project = fileURLToPath(new URL('..', import.meta.url))
const packed = process.argv[4] && path.resolve(process.argv[4])
const resources = packed ?? path.join(project, 'build')
const runtime = packed ? path.join(resources, 'extraResources', 'script-runtime') : path.join(resources, 'script-runtime', 'x64')
const ffmpeg = path.join(runtime, 'media', 'ffmpeg.exe')
const ffprobe = path.join(runtime, 'media', 'ffprobe.exe')
const archive = path.resolve(process.argv[2])
const sample = process.argv[3] && path.resolve(process.argv[3])
const source = path.join(fixture, '原片样本.mp4')
const destination = path.join(fixture, '交付目录')
const exec = promisify(execFile)
const require = createRequire(import.meta.url)
const originalLoad = Module._load
const originalTS = Module._extensions['.ts']
const database = new DatabaseSync(':memory:')
const quotes = new Map()
const requests = []
let submitted = 0
let accountHasBalance = false
let respondWithInvalidPlan = false
class FixtureCloudError extends Error {
  constructor(message, code) {
    super(message)
    this.code = code
  }
}
const selection = { dramaId: 'white-model-check', outputId: 'original', episode: 'sample.mp4' }
const remotePlan = { camera: '固定机位（测试服务响应）', cameraMode: 'fixed', blocking: '按测试影片的主体位置',
  actions: [{ at: .4, label: '对照动作时点' }], uncertainties: ['用于验证接口与本地工具调度'] }

if (packed) process.resourcesPath = packed
for (const name of Object.keys(process.env)) {
  if (/^(?:path|pythons?.*|drama_(?:ffmpeg|ffprobe).*)$/i.test(name)) delete process.env[name]
}
process.env.Path = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')

const stubs = {
  electron: {
    app: { isPackaged: !!packed, getAppPath: () => project, getPath: () => fixture },
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [destination] }) },
  },
  './media-ipc': { resolveStoryboardEpisode: async () => source },
  './drama-library-store': { getLibraryDrama: () => ({ directory: fixture, drama: { name: '白模验收', outputTitle: '', available: true } }) },
  './license-session': { licensing: { currentLicenseID: () => 'white-model-check' } },
  './personal-asset-store': { projectAssetDirections: () => '' },
  './settings-store': { getStoryboardConcurrency: () => 1, database: () => database },
  './cloud': { CloudError: FixtureCloudError },
  './material-cloud': {
    createMaterialQuote: async (kind, _title, _duration, assets, input) => {
      assert.equal(kind, 'storyboard')
      assert.ok(assets.length >= 1 && assets.length <= 5)
      assert.equal(assets.length, input.timestamps.length)
      assert.ok(assets.every(({ purpose, mime, bytes }) => purpose === 'storyboard_frame' && mime === 'image/png' && bytes.length > 8))
      assert.match(input.instruction, /走位/)
      const taskId = randomUUID()
      const result = respondWithInvalidPlan ? { plan: { ...remotePlan, actions: [{ at: -5, label: '错误时点' }] } }
        : submitted === 0 ? { sampleFrames: [.18], observations: '起幅画面可见' } : { plan: remotePlan }
      requests.push(input)
      quotes.set(taskId, result)
      return { taskId, quoteId: randomUUID(), amount: 500_000, expiresAt: new Date(Date.now() + 60_000).toISOString() }
    },
    submitMaterialQuote: async ({ taskId }) => {
      if (!accountHasBalance) throw new FixtureCloudError('AI 余额不足', 'INSUFFICIENT_QUOTA')
      submitted++
      return taskId
    },
    readMaterialJob: async (id) => ({ state: 'succeeded', artifact: Buffer.from(JSON.stringify(quotes.get(id))) }),
    discardMaterialQuote: async () => {},
  },
}

Module._load = function (name, parent, isMain) {
  return Object.hasOwn(stubs, name) ? stubs[name] : originalLoad.call(this, name, parent, isMain)
}
Module._extensions['.ts'] = (module, filename) => {
  const compilerOptions = { module: ts.ModuleKind.Node16, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), { fileName: filename, compilerOptions }).outputText, filename)
}

const keep = process.env.DRAMA_TEST_KEEP_WHITE_MODEL === '1'
try {
  const { installWhiteModelBlender, whiteModelStatus } = require(path.join(project, 'electron/service/white-model-runtime.ts'))
  const { controlStoryboardWorkflow, exportWhiteModel, readStoryboardWorkflow, reviewWhiteModel, savePhysicalCuts, startStoryboardWorkflow } =
    require(path.join(project, 'electron/service/storyboard-workflow.ts'))
  assert.equal(whiteModelStatus().analyzer, true)
  assert.equal(whiteModelStatus().blender, false)
  const fake = path.join(fixture, 'invalid.zip')
  await writeFile(fake, 'invalid')
  await assert.rejects(installWhiteModelBlender(fake), /官方 Windows x64 ZIP/)
  assert.equal((await installWhiteModelBlender(archive)).blender, true)
  await mkdir(destination)
  const sourceArgs = sample
    ? ['-stream_loop', '1', '-i', sample, '-t', '2.4', '-vf', 'scale=480:-2']
    : ['-f', 'lavfi', '-i', 'testsrc2=s=480x320:r=25:d=2.4,drawgrid=w=35:h=31:t=2:c=white@0.6']
  await exec(ffmpeg, ['-nostdin', '-v', 'error', ...sourceArgs, '-an', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', source])
  const expose = (file) => file
  const read = () => readStoryboardWorkflow(selection, expose)
  const start = (input) => startStoryboardWorkflow({ ...selection, style: 'source', budget: 0, ...input }, expose)
  async function settled(expected) {
    for (let index = 0; index < 480; index++) {
      const value = await read()
      if (['done', 'failed', 'paused'].includes(value?.state)) {
        assert.equal(value.state, expected, value.error ?? JSON.stringify(value.stages))
        await delay(20)
        return value
      }
      await delay(250)
    }
    assert.fail('Timed out waiting for white-model workflow')
  }
  await start({ through: 'cuts' })
  let workflow = await settled('done')
  await assert.rejects(start({ through: 'whiteModel', whiteModel: { mode: 'local' } }), /确认原片分镜切点/)
  savePhysicalCuts({ ...selection, revision: workflow.revision, cuts: [1200] }, expose)
  workflow = await settled('done')
  workflow = savePhysicalCuts({ ...selection, revision: workflow.revision }, expose)
  const [first, second] = workflow.shots
  await start({ through: 'whiteModel', whiteModel: { mode: 'local' } })
  const renders = path.join(fixture, 'workbench-data', 'storyboard', workflow.id, 'white-model')
  let rendering = false
  for (let attempt = 0; attempt < 150 && !rendering; attempt++) {
    const files = await readdir(renders, { recursive: true }).catch(() => [])
    rendering = files.some((file) => file.endsWith('blender.log'))
    if (!rendering) await delay(100)
  }
  assert.equal(rendering, true, 'The pause test must interrupt an active Blender render')
  await controlStoryboardWorkflow({ ...selection, through: 'whiteModel', action: 'pause' }, expose)
  workflow = await settled('paused')
  assert.ok(workflow.shots.every(({ whiteModel }) => !whiteModel))
  assert.ok(!(await readdir(renders, { recursive: true })).some((file) => file.endsWith('blender.log')))
  await controlStoryboardWorkflow({ ...selection, through: 'whiteModel', action: 'resume' }, expose)
  workflow = await settled('done')
  assert.equal(workflow.shots.length, 2)
  assert.equal(requests.length, 0, 'Offline mode must not call the AI API')
  assert.ok(workflow.shots.every(({ whiteModel }) => whiteModel?.mode === 'local' && !whiteModel.reviewed))
  const offline = workflow.shots[0].whiteModel
  const oldId = { ...selection, shotId: first.id, version: offline.version }
  await assert.rejects(exportWhiteModel({}, oldId), /先校对白模/)
  reviewWhiteModel(oldId, expose)
  assert.equal((await read()).shots[0].whiteModel.reviewed, true)
  assert.equal(await exportWhiteModel({}, oldId), true)
  const [exportName] = await readdir(destination)
  const exported = path.join(destination, exportName)
  assert.equal((await readdir(exported)).length, 5)
  const { stdout } = await exec(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_name,r_frame_rate:format=duration',
    '-of', 'json', path.join(exported, 'white-model.mp4')])
  const info = JSON.parse(stdout)
  assert.equal(info.streams[0].codec_name, 'h264')
  assert.equal(info.streams[0].r_frame_rate, '25/1')
  assert.ok(Math.abs(Number(info.format.duration) - 1.2) <= .04)
  assert.ok((await stat(path.join(exported, '关键帧对照.png'))).size > 0)
  const blender = path.join(fixture, 'white-model-runtime', 'blender-' + whiteModelStatus().version + '-windows-x64', 'blender.exe')
  await exec(blender, ['--background', '--disable-autoexec', path.join(exported, 'scene.blend'), '--python-exit-code', '1',
    '--python-expr', 'import bpy; s=bpy.context.scene; assert s.camera.animation_data.action; assert s.frame_end == 30'])
  const boundariesBefore = await readFile(path.join(exported, '提示词.md'), 'utf8')
  assert.match(boundariesBefore, /短于 2 秒/)
  await start({ through: 'whiteModel', whiteModel: { mode: 'ai', shotId: first.id } })
  workflow = await settled('failed')
  assert.match(workflow.error, /AI 余额不足/)
  assert.equal(workflow.shots[0].whiteModel.version, offline.version)
  assert.equal(submitted, 0)
  accountHasBalance = true
  await controlStoryboardWorkflow({ ...selection, through: 'whiteModel', action: 'retry' }, expose)
  workflow = await settled('done')
  assert.equal(requests.length, 3)
  assert.equal(submitted, 2)
  assert.deepEqual(requests[0].timestamps, requests[1].timestamps)
  assert.ok(requests[2].timestamps.every((at) => !requests[1].timestamps.includes(at)), 'Agent should ask for additional frames')
  assert.match(requests[2].instruction, /上一轮画面观察/)
  assert.equal(workflow.shots[0].whiteModel.mode, 'ai')
  assert.equal(workflow.shots[0].whiteModel.camera, remotePlan.camera)
  assert.equal(workflow.shots[0].whiteModel.reviewed, false)
  assert.equal(workflow.shots[1].whiteModel.mode, 'local')
  assert.throws(() => reviewWhiteModel(oldId, expose), /白模已更新/)
  respondWithInvalidPlan = true
  await start({ through: 'whiteModel', whiteModel: { mode: 'ai', shotId: second.id }, budget: 100 })
  workflow = await settled('failed')
  assert.match(workflow.shots[1].whiteModelError, /动作时点/)
  assert.equal(workflow.shots[1].whiteModel.mode, 'local', 'Failed reruns must preserve the last completed artifact')
  respondWithInvalidPlan = false
  await controlStoryboardWorkflow({ ...selection, through: 'whiteModel', action: 'retry' }, expose)
  workflow = await settled('done')
  assert.equal(workflow.shots[1].whiteModel.mode, 'ai')
  savePhysicalCuts({ ...selection, revision: workflow.revision, cuts: [1000] }, expose)
  workflow = await settled('done')
  assert.equal(workflow.physicalCuts.confirmed, false)
  assert.ok(workflow.shots.every(({ whiteModel }) => !whiteModel))
  console.log('PASS: pinned Blender import, pause/resume, local artifacts, balance and retry, Pi Skill and supplemental frames, plan validation, review/export, cut invalidation.')
} finally {
  Module._load = originalLoad
  if (originalTS) Module._extensions['.ts'] = originalTS
  else delete Module._extensions['.ts']
  database.close()
  if (keep) console.log('White-model output:', fixture)
  else await rm(fixture, { recursive: true, force: true })
}
