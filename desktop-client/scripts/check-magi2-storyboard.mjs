import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'

const run = promisify(execFile)
const [profile, drama, episode, countArgument = '10'] = process.argv.slice(2)
const count = Number(countArgument)
assert.ok(profile && drama && episode && Number.isSafeInteger(count) && count > 0,
  '用法：node scripts/check-magi2-storyboard.mjs <客户端数据目录> <剧名> <集文件名> [镜数]')

const root = path.resolve(profile, 'workbench-data')

async function media(tool, args) {
  const configured = tool === 'ffmpeg' ? process.env.DRAMA_FFMPEG_PATH : process.env.DRAMA_FFPROBE_PATH
  return run(configured || tool, args, { windowsHide: true, timeout: 60_000 })
}

async function decode(file, range = []) {
  await media('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', ...range, '-i', file, '-map', '0:v:0', '-f', 'null', '-'])
}

function findEpisode() {
  const db = new DatabaseSync(path.join(root, 'settings.sqlite'), { readOnly: true })
  try {
    const rows = db.prepare(`
      SELECT library.directory, library.name, workflow.value
      FROM storyboard_workflow AS workflow
      JOIN drama_library AS library ON library.id = workflow.drama_id
      WHERE library.name = ? AND library.present = 1
        AND json_extract(workflow.value, '$.episode') = ?
        AND json_extract(workflow.value, '$.outputId') = 'original'
    `).all(drama, episode)
    assert.equal(rows.length, 1, `需在客户端现有剧目中找到唯一的《${drama}》${episode}`)
    const { directory, name, value } = rows[0]
    return { original: path.join(directory, name, episode), workflow: JSON.parse(value) }
  } finally {
    db.close()
  }
}

const { original, workflow } = findEpisode()
const clips = path.join(root, 'storyboard', workflow.id)
const { stdout } = await media('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', original])
const sourceDuration = Number(stdout.trim())
assert.ok(sourceDuration > 0, '原片时长无效')
const shots = workflow.shots.slice(0, count)
assert.equal(shots.length, count, '客户端现有原片分镜不足')

const boards = workflow.pipeline?.boards ?? []
const jobs = Object.values(workflow.cloud ?? {})
const checked = []
for (const [index, shot] of shots.entries()) {
  const { beginSeconds, endSeconds } = shot
  assert.ok(beginSeconds >= 0 && endSeconds > beginSeconds && endSeconds <= sourceDuration + 0.05,
    `原片第 ${index + 1} 镜的时间范围无效`)
  if (shot.sourceClip) {
    await decode(path.join(clips, shot.sourceClip))
  } else {
    await decode(original, ['-ss', String(beginSeconds), '-t', String(endSeconds - beginSeconds)])
  }

  const anchored = boards.filter((board) => board.source?.shotId === shot.id)
  const videos = []
  for (const board of anchored.filter(({ video }) => video)) {
    const work = jobs.find(({ key }) => key.endsWith(`:pipelineVideo:${board.id}`))
    assert.ok(work?.jobId && work.completed && !work.failed, `原片第 ${index + 1} 镜的成片缺少已完成的云端作业`)
    await decode(path.join(clips, board.video))
    videos.push({ boardId: board.id, jobId: work.jobId })
  }
  checked.push({ number: index + 1, shotId: shot.id, beginSeconds, endSeconds, boards: anchored.length, videos })
}

const withVideo = checked.filter(({ videos }) => videos.length > 0).length
console.log(JSON.stringify({
  drama, episode, sourceDuration, sourceShotsChecked: checked.length, sourceShotsWithVideo: withVideo,
  stages: workflow.stages.filter(({ key }) => ['adaptation', 'boards', 'pipelineVideo'].includes(key)),
  shots: checked,
}, null, 2))
if (withVideo < checked.length) process.exitCode = 1
