import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, link, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'

const run = promisify(execFile)
const hash = (value) => createHash('sha256').update(value).digest('hex')
const acceptanceTitle = '归墟 · MAGI-2 分镜验收'
const shotIds = ['0', '1', '2', '4', '5', '6', '7', '9', '10', '11']
const batches = [shotIds.slice(0, 3), shotIds.slice(3, 6), shotIds.slice(6, 8), shotIds.slice(8)]
const [mode, profileArgument, outputArgument, analysisArgument] = process.argv.slice(2)
assert.ok((mode === 'prepare' || mode === 'verify') && profileArgument && outputArgument,
  'Usage: node scripts/check-magi2-storyboard.mjs prepare|verify <client-profile> <output-directory> [normalized-analysis]')
const profile = path.resolve(profileArgument)
const output = path.resolve(outputArgument)
const stateFile = path.join(profile, 'workbench-data', 'settings.sqlite')
const storyboardRoot = path.join(profile, 'workbench-data', 'storyboard')
const inputFile = path.join(output, 'shot-plan.json')
const now = new Date().toISOString()
const db = new DatabaseSync(stateFile, { readOnly: mode === 'verify' })

async function media(tool, args) {
  const configured = tool === 'ffmpeg' ? process.env.DRAMA_FFMPEG_PATH : process.env.DRAMA_FFPROBE_PATH
  return run(configured || tool, args, { windowsHide: true, timeout: 60_000 })
}

async function prepare() {
  assert.ok(analysisArgument, 'prepare requires the normalized analysis of 归墟 Episode 1')
  const drama = db.prepare('SELECT * FROM drama_library WHERE name = ? AND present = 1').get('归墟')
  assert.ok(drama, 'Import 归墟 into the client library before preparing the acceptance project')
  const [episode] = JSON.parse(drama.episodes)
  const original = db.prepare(`SELECT value FROM storyboard_workflow WHERE drama_id = ?
    AND json_extract(value, '$.episode') = ? AND json_extract(value, '$.outputId') = 'original' ORDER BY rowid DESC LIMIT 1`)
    .get(drama.id, episode.name)
  assert.ok(original, 'Complete the original episode script review before creating the acceptance fixture')
  const workflow = JSON.parse(original.value)
  assert.ok(workflow.license && workflow.stages.some(({ key, state }) => key === 'script' && state === 'done'))
  const analysis = JSON.parse(await readFile(analysisArgument, 'utf8'))
  const scene = analysis.scenes[0]
  const originalFile = path.join(drama.directory, drama.name, episode.name)
  const acceptanceDirectory = path.join(drama.directory, acceptanceTitle)
  const dramaId = hash(process.platform === 'win32' ? acceptanceDirectory.toLowerCase() : acceptanceDirectory)
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM drama_library WHERE id = ?').get(dramaId).total, 0,
    'The acceptance project already exists. Verify or resume it in the client.')
  const originalInfo = await stat(originalFile)
  await mkdir(output, { recursive: true })
  await mkdir(acceptanceDirectory)

  const episodes = []
  const entries = []
  const plan = []
  const done = new Set(['source', 'cuts', 'analysis', 'script', 'adaptation', 'boards', 'stills'])
  for (const [batchIndex, ids] of batches.entries()) {
    const name = `第0${batchIndex + 1}集.mp4`
    episodes.push({ name, bytes: originalInfo.size })
    await link(originalFile, path.join(acceptanceDirectory, name))
    const id = hash(JSON.stringify([workflow.license, dramaId, 'original', name]))
    const root = path.join(storyboardRoot, id)
    await mkdir(root, { recursive: true })
    const boards = []
    for (const segmentId of ids) {
      const segment = scene.segments.find((item) => item.id === segmentId)
      assert.ok(segment?.image && segment.description, `Missing source evidence for ${segmentId}`)
      const number = shotIds.indexOf(segmentId) + 1
      const boardId = `magi2-${String(number).padStart(2, '0')}`
      const image = `${boardId}.png`
      const frame = path.join(path.dirname(analysisArgument), 'volc-result', segment.image)
      await media('ffmpeg', ['-nostdin', '-v', 'error', '-i', frame, '-vf', 'scale=720:-2', '-frames:v', '1', path.join(root, image)])
      const description = segment.description
      const prompt = `复刻参考图的主体、雨夜色温、空间、镜头角度和构图。用一个连续的竖屏短镜头完成以下动作：${description} 不添加字幕、标志或额外人物。`
      const dialogue = description.match(/“([^”]+)”/)?.[1] ?? ''
      const source = { sceneId: scene.id, shotId: segmentId, startMs: segment.startMs, endMs: segment.endMs,
        actions: [description], characterIds: segment.characterIds ?? [] }
      boards.push({ id: boardId, description, prompt, dialogue, assets: [], image, source })
      plan.push({ number, episode: name, workflowId: id, boardId, source, description, prompt, dialogue })
    }
    const script = boards.map(({ description }, index) => `${index + 1}. ${description}`).join('\n')
    const value = { id, dramaId, episode: name, outputId: 'original', state: 'paused', through: 'boards',
      license: workflow.license, revision: 1, style: 'source', budget: 1, reserved: 0, createdAt: now, updatedAt: now,
      duration: workflow.duration, aspectRatio: '9:16', cloud: {}, images: {}, analyzed: [], shots: [], characters: [], script,
      stages: workflow.stages.map(({ key, label }) => ({ key, label, state: done.has(key) ? 'done' : 'pending' })),
      pipeline: { adaptation: script, adaptationReview: { round: 1, confirmed: true }, boards, assets: [], exports: 0 } }
    entries.push(value)
  }
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;')
  try {
    db.prepare(`INSERT INTO drama_library (id,root_key,directory,name,episodes,output_title,present)
      VALUES (?,?,?,?,?,?,1)`).run(dramaId, drama.root_key, drama.directory, acceptanceTitle, JSON.stringify(episodes), '')
    for (const item of entries) db.prepare('INSERT INTO storyboard_workflow (id,drama_id,value) VALUES (?,?,?)')
      .run(item.id, dramaId, JSON.stringify(item))
    db.exec('COMMIT;')
  } catch (error) {
    db.exec('ROLLBACK;')
    throw error
  }
  await writeFile(inputFile, JSON.stringify({ project: acceptanceTitle, dramaId, shots: plan }, null, 2), { flag: 'wx' })
  console.log(`${acceptanceTitle} · ${plan.length} 个镜头 · ${episodes.length} 个批次`)
}

async function verify() {
  const plan = JSON.parse(await readFile(inputFile, 'utf8'))
  assert.equal(plan.shots.length, 10)
  const results = []
  for (const shot of plan.shots) {
    const stored = db.prepare('SELECT value FROM storyboard_workflow WHERE id = ?').get(shot.workflowId)
    assert.ok(stored, `Missing client workflow ${shot.episode}`)
    const workflow = JSON.parse(stored.value)
    const board = workflow.pipeline.boards.find(({ id }) => id === shot.boardId)
    const work = Object.values(workflow.cloud).find(({ key }) => key.endsWith(`:pipelineVideo:${board.id}`))
    if (!board.video) {
      const status = work?.failed || work && workflow.state === 'failed' ? 'failed' : work ? 'pending' : 'not_submitted'
      results.push({ ...shot, jobId: work?.jobId, status, error: status === 'failed' ? workflow.error : undefined })
      continue
    }
    assert.ok(work?.jobId, `Missing workbench AI job for shot ${shot.number}`)
    const file = path.join(storyboardRoot, shot.workflowId, board.video)
    const { stdout } = await media('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file])
    const metadata = JSON.parse(stdout)
    const video = metadata.streams.find(({ codec_type }) => codec_type === 'video')
    const audio = metadata.streams.find(({ codec_type }) => codec_type === 'audio')
    const duration = Number(metadata.format.duration)
    const requestedSeconds = workflow.pipeline.videoOptions.duration
    assert.deepEqual([video.width, video.height], [1080, 1920], `Shot ${shot.number} has the wrong resolution`)
    assert.ok(audio && Math.abs(duration - requestedSeconds) <= 0.7, `Shot ${shot.number} has unexpected audio or duration`)
    await media('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-i', file, '-f', 'null', '-'])
    const name = `分镜-${String(shot.number).padStart(2, '0')}.mp4`
    await copyFile(file, path.join(output, name))
    results.push({ ...shot, jobId: work.jobId, status: 'succeeded', file: name, requestedSeconds, duration,
      resolution: `${video.width}×${video.height}`, audio: audio.codec_name, bytes: Number(metadata.format.size) })
  }
  const passed = results.filter(({ status }) => status === 'succeeded').length
  await writeFile(path.join(output, '验收结果.json'), JSON.stringify({ total: results.length, passed, shots: results }, null, 2))
  console.log(`已通过 ${passed}/${results.length} 镜`)
  if (passed !== results.length) process.exitCode = 1
}

try {
  await (mode === 'prepare' ? prepare() : verify())
} finally {
  db.close()
}
