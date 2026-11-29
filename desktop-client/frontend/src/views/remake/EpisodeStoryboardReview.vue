<script setup lang="ts">
import { computed, ref } from 'vue'
import { minimumShotMs, workflowInProgress, type AdaptationRowEdit, type StoryboardWorkflow, type WorkflowShot } from '../../../../shared/storyboard-workflow'
import { materialRequest } from '../../api/materials'
import EpisodeDramaAnalysis from './EpisodeDramaAnalysis.vue'

const props = defineProps<{ workflow: StoryboardWorkflow; mode: 'source' | 'adaptation' }>()
const emit = defineEmits<{
  updated: [workflow: StoryboardWorkflow]
  play: [shot: WorkflowShot]
  image: [url: string, title: string]
}>()

const workflow = props.workflow
const selection = { dramaId: workflow.dramaId, outputId: workflow.outputId, episode: workflow.episode, revision: workflow.revision }
const working = workflowInProgress(workflow.state)
const physical = workflow.physicalCuts
const review = workflow.pipeline?.adaptationReview
const boards = workflow.pipeline?.boards ?? []
const rows = ref(boards.flatMap(({ edit }) => edit ? [{ ...edit }] : []))
const characters = new Map(workflow.characters.map((person) => [person.id, person]))
const shotsById = new Map(workflow.shots.map((shot) => [shot.id, shot]))
const sceneNumbers = new Map(workflow.reverseScript?.scenes.map(({ id }, index) => [id, index + 1]))
const originalCuts = physical?.cuts ?? workflow.shots.slice(1).map(({ beginSeconds }) => Math.round(beginSeconds! * 1000))
const cuts = ref([...originalCuts])
const newCut = ref<number>()
const feedback = ref('')
const pending = ref(false)
const error = ref('')
const cutsChanged = computed(() => cuts.value.length !== originalCuts.length || cuts.value.some((cut, index) => cut !== originalCuts[index]))
const showPhysical = computed(() => workflow.stages.find(({ key }) => key === 'cuts')?.state === 'done')
const canEditCuts = computed(() => !working && (showPhysical.value || workflow.through === 'cuts' && workflow.state === 'failed') && !!physical)
const canEditRows = !working && workflow.stages.some(({ key, state }) => key === 'adaptation' && state === 'done')
const unresolved = computed(() => rows.value.filter((row) => !!row.issue).length)

function timecode(ms: number) {
  ms = Math.round(ms)
  const hours = Math.floor(ms / 3_600_000)
  const minutes = Math.floor(ms / 60_000) % 60
  const seconds = ((ms % 60_000) / 1000).toFixed(3).padStart(6, '0')
  return [hours ? String(hours).padStart(2, '0') : '', String(minutes).padStart(2, '0'), seconds].filter(Boolean).join(':')
}

function addBoundary() {
  const at = newCut.value
  if (typeof at !== 'number' || cuts.value.includes(at)) return
  cuts.value = [...cuts.value, at].sort((a, b) => a - b)
  newCut.value = undefined
}

function crossing(at: number) {
  return (workflow.reverseScript?.cues ?? physical?.subtitles ?? []).filter(({ startMs, endMs }) => startMs < at && at < endMs)
}

function cast(shot: WorkflowShot) {
  return shot.characters.flatMap((id) => {
    const character = characters.get(id)
    if (!character) return []
    const evidence = shot.characterEvidence?.find(({ characterId }) => characterId === id)
    const frame = evidence?.frame === 0 ? shot : evidence?.frame !== undefined ? shot.grid[evidence.frame - 1] : undefined
    return [{ ...character, wardrobe: evidence?.wardrobe || character.wardrobe, frame }]
  })
}

async function save(action: 'cuts' | 'cuts-confirm' | 'rows' | 'rows-confirm' | 'feedback' | 'archive') {
  if (pending.value) return
  error.value = ''
  pending.value = true
  try {
    if (action === 'archive') {
      await materialRequest('controller/materials/exportDramaAnalysis', selection)
      return
    }
    const updated = action === 'cuts' || action === 'cuts-confirm'
      ? await materialRequest('controller/materials/savePhysicalCuts', { ...selection, cuts: action === 'cuts' ? [...cuts.value] : undefined })
      : await materialRequest('controller/materials/saveAdaptationReview', { ...selection, rows: rows.value.map((row) => ({ ...row })), confirm: action === 'rows-confirm',
        feedback: action === 'feedback' ? feedback.value.trim() : undefined })
    emit('updated', updated)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '保存失败'
  } finally {
    pending.value = false
  }
}

function previewBoard(shotId: string) {
  const shot = shotsById.get(shotId)
  if (shot) emit('play', shot)
}

function sourceFor(index: number) {
  return boards[index]!.source!
}

function timeLimit(row: AdaptationRowEdit, index: number) {
  const maximum = sourceFor(index).endMs - sourceFor(index).startMs
  return row.durationMs >= Math.min(minimumShotMs, maximum) && row.durationMs <= maximum ? undefined : 'error'
}
</script>

<template>
  <section class="episode-review">
    <a-alert v-if="error" type="error" show-icon :message="error" />
    <a-alert v-else-if="workflow.state === 'queued'" type="info" show-icon
      :message="workflow.queuePosition ? '排队中 · 总队列第 ' + workflow.queuePosition + ' 位' : '排队中'" />
    <a-alert v-else-if="working" type="info" show-icon message="正在处理，完成后会刷新结果。" />
    <a-alert v-else-if="workflow.state === 'failed' && workflow.error" type="error" show-icon :message="workflow.error" />
    <template v-if="mode === 'source' && physical">
      <div class="episode-review-actions">
        <a-tag :color="physical.confirmed ? 'green' : 'gold'">{{ physical.confirmed ? '切点已确认' : '切点待确认' }}</a-tag>
        <template v-if="canEditCuts">
          <a-button type="primary" :loading="pending" :disabled="cutsChanged || physical.confirmed || !showPhysical" @click="save('cuts-confirm')">确认切点</a-button>
          <a-button :loading="pending" :disabled="!cutsChanged" @click="save('cuts')">按新切点重新切割</a-button>
        </template>
        <span>全长 {{ timecode(physical.durationMs) }}</span>
      </div>
      <template v-if="canEditCuts">
        <details v-if="cuts.length || physical.durationMs >= minimumShotMs * 2">
          <summary>调整、合并或新增切点</summary>
          <p v-if="workflow.script">更新切点后需要重新反推剧本和生成改编分镜。</p>
          <div v-for="(cut, index) in cuts" :key="index" class="episode-review-boundary">
            <a-input-number v-model:value="cuts[index]" :min="minimumShotMs" :max="physical.durationMs - minimumShotMs" :precision="0"
              :aria-label="'切点 ' + (index + 1) + '（毫秒）'" addon-after="ms" />
            <a-button size="small" type="text" @click="cuts.splice(index, 1)">移除并合并相邻片段</a-button>
            <small v-for="(cue, cueIndex) in crossing(cut)" :key="cueIndex">{{ timecode(cue.startMs) }}–{{ timecode(cue.endMs) }} · {{ cue.text }}</small>
          </div>
          <div class="episode-review-actions">
            <a-input-number v-model:value="newCut" :min="minimumShotMs" :max="physical.durationMs - minimumShotMs" :precision="0"
              placeholder="原片时间（毫秒）" aria-label="新增切点时间（毫秒）" />
            <a-button :disabled="!newCut" @click="addBoundary">新增切点</a-button>
          </div>
        </details>
        <a-alert v-if="cuts.some((at) => crossing(at).length)" type="warning" show-icon
          message="部分切点落在原字幕对白中，可展开调整切点，核对后再确认。" />
      </template>
      <EpisodeDramaAnalysis v-if="workflow.dramaAnalysis" :analysis="workflow.dramaAnalysis" :exporting="pending"
        @export="save('archive')" @image="(url, title) => emit('image', url, title)" />
      <details v-if="workflow.characters.length">
        <summary>角色登记表 · {{ workflow.characters.length }} 人</summary>
        <ul>
          <li v-for="person in workflow.characters" :key="person.id">
            <b>{{ person.name }}</b> · 出场 {{ workflow.shots.filter((shot) => shot.characters.includes(person.id)).length }} 镜
            <span v-if="person.appearance"> · {{ person.appearance }}</span>
          </li>
        </ul>
      </details>
      <ol class="episode-review-clips">
        <li v-for="(shot, index) in workflow.shots" :key="shot.id">
          <button v-if="shot.image" class="episode-review-thumbnail" type="button" :aria-label="'播放原片第 ' + (index + 1) + ' 镜'" @click="emit('play', shot)">
            <img :src="shot.image" alt="" loading="lazy" />
          </button>
          <div>
            <b>第 {{ index + 1 }} 镜 · {{ timecode(shot.beginSeconds! * 1000) }}–{{ timecode(shot.endSeconds! * 1000) }}</b>
            <p v-if="shot.description">{{ shot.description }}</p>
            <p v-if="shot.dramaEvidence?.camera">{{ Object.values(shot.dramaEvidence.camera).filter(Boolean).join(' · ') }}</p>
            <p v-if="shot.dramaEvidence?.visual">{{ Object.values(shot.dramaEvidence.visual).filter(Boolean).join(' · ') }}</p>
            <p v-if="shot.ambience">{{ shot.ambience }}</p>
            <div v-if="shot.characterEvidence" class="episode-review-cast">
              <span v-if="!shot.characters.length">该镜未识别出可辨认人物</span>
              <div v-for="person in cast(shot)" :key="person.id">
                <button v-if="person.frame?.image || person.reference" class="episode-review-face" type="button"
                  :aria-label="'查看' + person.name + '的原片参考图'" @click="emit('image', person.frame?.image || person.reference!, person.name + ' · 原片参考图')">
                  <img :src="person.frame?.image || person.reference" alt="" loading="lazy" />
                </button>
                <span><b>{{ person.name }}</b><small v-if="person.wardrobe">{{ person.wardrobe }}</small></span>
              </div>
            </div>
            <span v-else>角色待提取</span>
          </div>
          <a-button size="small" @click="emit('play', shot)">播放片段</a-button>
        </li>
      </ol>
    </template>
    <template v-else-if="mode === 'adaptation' && review">
      <div class="episode-review-actions">
        <a-tag :color="review.confirmed ? 'green' : 'gold'">{{ review.confirmed ? '已确认' : '待确认' }}</a-tag>
        <span>{{ rows.length }} 镜 · {{ (rows.reduce((sum, row) => sum + (row.durationMs || 0), 0) / 1000).toFixed(2) }} 秒</span>
        <a-button v-if="canEditRows" :loading="pending" @click="save('rows')">保存修改</a-button>
        <a-button v-if="canEditRows" type="primary" :disabled="!!unresolved" :loading="pending" @click="save('rows-confirm')">确认分镜表</a-button>
      </div>
      <a-alert v-if="unresolved" type="warning" show-icon :message="unresolved + ' 镜有画面支撑缺口，修订并标记已处理后可确认。'" />
      <div class="episode-review-table">
        <table>
          <thead><tr><th scope="col">镜号与原片</th><th scope="col">时长与动作锚点</th><th scope="col">剧情与台词</th><th scope="col">运镜与画面提示词</th></tr></thead>
          <tbody>
            <tr v-for="(row, index) in rows" :key="boards[index]!.id">
              <th scope="row">
                第 {{ sceneNumbers.get(sourceFor(index).sceneId) }} 场 · 第 {{ index + 1 }} 镜
                <small>{{ timecode(sourceFor(index).startMs) }}–{{ timecode(sourceFor(index).endMs) }}</small>
                <a-button size="small" @click="previewBoard(sourceFor(index).shotId)">回看原片</a-button>
                <small v-if="boards[index]!.assets.length">{{ boards[index]!.assets.join('、') }}</small>
              </th>
              <td>
                <a-input-number v-model:value="row.durationMs" :min="Math.min(minimumShotMs, sourceFor(index).endMs - sourceFor(index).startMs)"
                  :max="sourceFor(index).endMs - sourceFor(index).startMs" :precision="0" :status="timeLimit(row, index)" addon-after="ms"
                  :disabled="!canEditRows" :aria-label="'第 ' + (index + 1) + ' 镜时长（毫秒）'" />
                <a-select v-model:value="row.actionIndex" :disabled="!canEditRows" placeholder="动作锚点"
                  :aria-label="'第 ' + (index + 1) + ' 镜动作锚点'"
                  :options="sourceFor(index).actions.map((label, value) => ({ label, value }))" />
                <small>{{ sourceFor(index).actions[row.actionIndex] }}</small>
              </td>
              <td>
                <a-textarea v-model:value="row.description" :disabled="!canEditRows" :maxlength="500" :rows="2" placeholder="剧情动作" aria-label="剧情动作" />
                <a-textarea v-model:value="row.dialogue" :disabled="!canEditRows" :maxlength="350" :rows="2" placeholder="台词" aria-label="台词" />
                <div v-if="row.issue" class="episode-review-issue">
                  {{ row.issue }}
                  <a-button size="small" :disabled="!canEditRows" @click="row.issue = ''">标为已处理</a-button>
                </div>
              </td>
              <td>
                <a-input v-model:value="row.camera" :disabled="!canEditRows" :maxlength="120" placeholder="运镜" aria-label="运镜" />
                <a-textarea v-model:value="row.prompt" :disabled="!canEditRows" :maxlength="650" :rows="3" placeholder="画面提示词" aria-label="画面提示词" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <details v-if="canEditRows && review.round === 1 && !review.confirmed">
        <summary>提交一次人工反馈给编剧与导演</summary>
        <p>反馈会基于当前分镜表重新生成，继续使用本集累计报价预算。</p>
        <a-textarea v-model:value="feedback" :maxlength="1200" :rows="3" placeholder="说明需要修订的镜号和要求" aria-label="人工反馈" />
        <a-button :disabled="!feedback.trim()" :loading="pending" @click="save('feedback')">提交并重新生成</a-button>
      </details>
    </template>
  </section>
</template>

<style scoped>
.episode-review { display: grid; gap: 12px; }
.episode-review-actions, .episode-review-boundary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.episode-review-boundary { margin: 8px 0; }
.episode-review-boundary small { flex-basis: 100%; white-space: pre-line; }
.episode-review summary { cursor: pointer; margin-bottom: 8px; }
.episode-review-clips { list-style: none; margin: 0; padding: 0; }
.episode-review-clips li { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: start; gap: 12px; padding: 10px 0; border-bottom: 1px solid var(--ant-color-border-secondary, #80808035); }
.episode-review-clips li > div { grid-column: 2; }
.episode-review-clips li p { margin: 4px 0; }
.episode-review-thumbnail, .episode-review-face { padding: 0; border: 0; background: transparent; cursor: pointer; }
.episode-review-thumbnail img { display: block; width: 92px; height: 60px; object-fit: contain; border-radius: 4px; }
.episode-review-cast { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
.episode-review-cast > div { display: flex; align-items: center; gap: 6px; }
.episode-review-face img { display: block; width: 48px; height: 34px; object-fit: cover; border-radius: 4px; }
.episode-review small { display: block; margin-top: 4px; overflow-wrap: anywhere; }
.episode-review-table { overflow-x: auto; }
.episode-review-table table { width: 100%; min-width: 820px; table-layout: fixed; border-collapse: collapse; text-align: left; }
.episode-review-table th, .episode-review-table td { padding: 8px; vertical-align: top; border-bottom: 1px solid var(--ant-color-border-secondary, #80808035); }
.episode-review-table th:first-child { width: 175px; }
.episode-review-table th small, .episode-review-table td > * { margin-bottom: 6px; }
.episode-review-table td > :deep(.ant-select), .episode-review-table td > :deep(.ant-input-number-group-wrapper) { width: 100%; }
.episode-review-issue { overflow-wrap: anywhere; }
</style>
