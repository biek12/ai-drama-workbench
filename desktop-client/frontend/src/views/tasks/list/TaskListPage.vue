<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RightOutlined } from '@ant-design/icons-vue'
import { useRoute, useRouter } from 'vue-router'
import PageHeading from '../../../components/PageHeading.vue'
import RouteButton from '../../../components/RouteButton.vue'
import { demoTasks, taskKindLabels, taskStatusColors } from '../../../demo/tasks'
import { RouteName } from '../../../router/names'
import { useProductionStore } from '../../../stores/production'
import { ipcMode } from '../../../utils/ipcRenderer'
import SelectedDramaList from '../../production/SelectedDramaList.vue'
import ProductionResults from '../../production/ProductionResults.vue'
import TranscodeActions from '../../production/TranscodeActions.vue'
import RemakeTaskDetails from './RemakeTaskDetails.vue'
import { reverseStep, sourceAssetStep } from './remake-task-progress'
import { mediaRequest } from '../../../api/media'
import { materialRequest } from '../../../api/materials'
import { assetRequest } from '../../../api/personal-assets'
import { errorMessage } from '../../../api/settings'
import { assetKinds, type AssetGeneration } from '../../../../../shared/personal-assets'
import { workflowLabels, type WorkflowSummary } from '../../../../../shared/storyboard-workflow'
import {
  canRetryTranscode, productionStateColors, productionStateLabels, transcodeOrder, transcodeStateLabel,
  type ProductionRun, type TranscodeControl,
} from '../../../../../shared/production'

const route = useRoute()
const router = useRouter()
const production = useProductionStore()
const isDesktop = ipcMode !== 'mock'
const taskLabels = { ...taskKindLabels, reverse: '剧本反推', 'source-assets': '素材生成' }
const kindOptions = Object.entries(isDesktop ? taskLabels : taskKindLabels).map(([value, label]) => ({ label, value }))
const kind = computed(() => typeof route.query.kind === 'string' ? route.query.kind : undefined)
const status = computed(() => typeof route.query.status === 'string' ? route.query.status : undefined)
const statusOptions = computed(() => {
  if (!isDesktop) return Object.keys(taskStatusColors).map((value) => ({ label: value, value }))
  const labels = new Set(!kind.value || kind.value === 'draft' ? Object.values(productionStateLabels) : [])
  if (!kind.value || kind.value === 'transcode') {
    for (const label of ['失败', '部分成功', '转码中', '正在暂停', '已暂停', '待转码', '已完成']) labels.add(label)
  }
  if (!kind.value || kind.value === 'reverse' || kind.value === 'source-assets') {
    for (const row of remakeRows.value) if (!kind.value || row.kind === kind.value) labels.add(row.label)
  }
  return [...labels].map((value) => ({ label: value, value }))
})
const currentTranscode = computed(() => route.query.view === 'current' && kind.value === 'transcode' &&
  production.operation?.action === 'transcode' ? production.operation.dramas : [])
const rows = computed(() => demoTasks.filter((task) =>
  (!kind.value || task.kind === kind.value) && (!status.value || task.status === status.value),
))
function taskLabel(run: ProductionRun): string {
  return run.kind === 'transcode' ? transcodeStateLabel(run.state, run.pauseState) : productionStateLabels[run.state]
}

const workflows = ref<WorkflowSummary[]>([])
const generationJobs = ref<AssetGeneration[]>([])
const remakeError = ref('')
type TaskRow = { id: string; kind: keyof typeof taskLabels; title: string; label: string; color: string; updatedAt?: string;
  summary?: string; dramaId?: string; episode?: string; job?: AssetGeneration; run?: ProductionRun; workflow?: WorkflowSummary }
const generationLabels = { queued: '排队中', working: '生成中', awaiting_review: '待验收', succeeded: '已完成', failed: '失败' }

const remakeRows = computed<TaskRow[]>(() => [
  ...workflows.value.flatMap((run): TaskRow[] => {
    const id = JSON.stringify([run.dramaId, run.episode])
    const title = (run.projectTitle || run.dramaId) + ' · ' + run.episode
    const runningReverse = run.through === 'script' && !run.scriptReady
    const reverse = run.reverseProgress
    const reverseCount = reverse?.phase === 'clips' && reverse.clipsTotal ? `${reverse.clipsReady}/${reverse.clipsTotal} 镜预览`
      : run.stageStates?.analysis === 'running' && run.shotCount && reverse ? `${reverse.analyzedShots}/${run.shotCount} 镜已分析`
        : !run.cloudState && run.stageStates?.cuts === 'running' && reverse?.cutsTotal ? `${run.shotCount}/${reverse.cutsTotal} 镜已抽帧` : undefined
    const result: TaskRow[] = [{ id: 'reverse:' + id, kind: 'reverse', title,
      label: run.scriptReady ? '已完成' : workflowLabels[run.state],
      color: run.scriptReady ? 'success' : run.state === 'failed' ? 'error' : run.state === 'paused' ? 'default' : 'processing',
      dramaId: run.dramaId, episode: run.episode, updatedAt: run.through === 'script' ? run.updatedAt : undefined,
      workflow: run, summary: runningReverse ? run.error || [reverseStep(run), reverseCount].filter(Boolean).join(' · ') : undefined }]
    if (run.autoSourceAssets) {
      const stage = run.stageStates?.sourceAssets
      const state = stage === 'done' ? 'done' : stage === 'failed' ? 'failed' : run.scriptReady && run.through === 'script' ? run.state : 'idle'
      const progress = run.sourceAssetProgress
      const count = progress?.total !== undefined ? `已处理 ${progress.processed}/${progress.total} 项` : undefined
      result.push({ id: 'source-assets:' + id, kind: 'source-assets', title, dramaId: run.dramaId, episode: run.episode,
        label: !run.scriptReady ? '等待剧本反推' : state === 'done' ? '已完成' : workflowLabels[state],
        color: state === 'done' ? 'success' : state === 'failed' ? 'error' : state === 'paused' ? 'default' : 'processing',
        workflow: run, summary: stage === 'failed' ? run.stageMessages?.sourceAssets || run.error : [sourceAssetStep(run), count].filter(Boolean).join(' · '),
        updatedAt: run.through === 'script' ? run.updatedAt : undefined })
    }
    return result
  }),
  ...generationJobs.value.flatMap((job): TaskRow[] => job.state === 'quoted' || job.state === 'canceled' ? [] : [{
    id: 'image:' + job.id, kind: 'source-assets', title: job.name, dramaId: job.projectId, job,
    label: generationLabels[job.state === 'working' && job.progress === 'queued' ? 'queued' : job.state],
    color: job.state === 'failed' ? 'error' : job.state === 'succeeded' ? 'success' : 'processing',
    summary: job.error || [job.kind && assetKinds[job.kind].label,
      workflows.value.find(({ dramaId }) => dramaId === job.projectId)?.projectTitle, job.projectSource?.episode].filter(Boolean).join(' · '),
    updatedAt: job.updatedAt,
  }]),
].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')))
const realRows = computed(() => {
  const runs = [...production.runs].sort((a, b) => transcodeOrder(a.state, a.pauseState) - transcodeOrder(b.state, b.pauseState))
  const rows: TaskRow[] = runs.map((run) => ({ id: run.id, run, kind: run.kind, title: run.dramas.map(({ name }) => name).join('、'),
    label: taskLabel(run), color: run.pauseState === 'paused' ? 'default' : productionStateColors[run.state], updatedAt: run.updatedAt }))
  return [...remakeRows.value, ...rows].filter((row) => (!kind.value || row.kind === kind.value) && (!status.value || row.label === status.value))
})
const selectedRun = computed(() => production.runs.find(({ id }) => id === route.query.run))
const selectedTask = computed(() => remakeRows.value.find(({ id }) => id === route.query.task))
const relatedAssetJobs = computed(() => {
  const task = selectedTask.value
  if (!task?.dramaId || !task.episode || task.job) return []
  return generationJobs.value.filter((job) => job.projectId === task.dramaId && job.state !== 'quoted' && job.state !== 'canceled' &&
    (job.projectSource?.episode === task.episode || job.projectSource?.evidence?.some(({ episode }) => episode === task.episode)))
})
const working = computed(() => production.runs.some(({ state }) => state === 'waiting' || state === 'working'))
const submitError = ref('')
const submitting = ref(false)
const pendingAction = ref<{ id: string; dramaId?: string }>()

let timer: ReturnType<typeof setInterval> | undefined
let readingRemake = false
let disposed = false
async function refreshRemake() {
  if (readingRemake || disposed) return
  readingRemake = true
  try {
    const task = selectedTask.value
    const assetDetails = task?.kind === 'source-assets' && !task.job && task.dramaId && task.episode
      ? { dramaId: task.dramaId, episode: task.episode } : undefined
    const [runs, jobs] = await Promise.allSettled([
      materialRequest('controller/materials/listWorkflows', { assetDetails }),
      assetRequest('controller/assets/projectJobs', {}),
    ])
    if (disposed) return
    if (runs.status === 'fulfilled') workflows.value = runs.value
    if (jobs.status === 'fulfilled') {
      generationJobs.value = jobs.value
      const active = jobs.value.filter(({ state }) => state === 'working')
      const checked = await Promise.allSettled(active.map(({ id }) => assetRequest('controller/assets/check', { id })))
      if (disposed) return
      const updates = new Map(checked.flatMap((result) => result.status === 'fulfilled' ? [[result.value.id, result.value] as const] : []))
      generationJobs.value = jobs.value.map((job) => updates.get(job.id) ?? job)
    }
    remakeError.value = [runs, jobs].flatMap((result) => result.status === 'rejected' ? [errorMessage(result.reason)] : []).join('；')
  } finally { readingRemake = false }
}
onMounted(() => {
  if (!isDesktop) return
  const refresh = () => { void production.readRuns(); void refreshRemake() }
  refresh()
  timer = setInterval(refresh, 1250)
})
watch(() => route.query.task, () => { if (isDesktop) void refreshRemake() })
onUnmounted(() => { disposed = true; clearInterval(timer) })

async function startTranscode() {
  if (submitting.value || working.value) return
  submitting.value = true
  submitError.value = ''
  try {
    const run = await mediaRequest('controller/production/startTranscode', {
      dramas: currentTranscode.value.map(({ id, outputTitle }) => ({ id: id ?? '', title: outputTitle })),
    })
    await production.readRuns(true)
    await router.replace({ name: RouteName.tasks, query: { kind: 'transcode', run: run.id } })
  } catch (error) { submitError.value = errorMessage(error) }
  finally { submitting.value = false }
}

async function manageTranscode(run: ProductionRun, action: TranscodeControl | 'retry', dramaId?: string) {
  if (pendingAction.value) return
  pendingAction.value = { id: run.id, dramaId }
  submitError.value = ''
  try {
    if (action === 'retry') {
      const retry = await mediaRequest('controller/production/retryTranscode', { id: run.id, dramaId })
      await production.readRuns(true)
      await router.push({ name: RouteName.tasks, query: { kind: 'transcode', run: retry.id } })
    } else {
      await mediaRequest('controller/production/controlTranscode', { id: run.id, dramaId, action })
      await production.readRuns(true)
    }
  } catch (error) {
    submitError.value = errorMessage(error)
  } finally {
    pendingAction.value = undefined
  }
}

function canRetryRun(run: ProductionRun): boolean {
  return (run.state === 'failed' || run.state === 'partial') && run.dramas.some(canRetryTranscode)
}

async function openOutput(dramaId: string, episode: string) {
  if (!selectedRun.value) return
  try {
    await mediaRequest('controller/production/openOutput', { id: selectedRun.value.id, dramaId, episode })
  } catch (error) { submitError.value = errorMessage(error) }
}

/** 展示用更新时间（按任务编号） */
const taskUpdatedAt: Record<string, string> = {
  'DEMO-001': '09:42:18',
  'DEMO-002': '08:15:30',
  'DEMO-003': '昨天',
}

function filter(field: 'kind' | 'status', value: unknown): void {
  const query = { ...route.query, [field]: typeof value === 'string' ? value : undefined }
  if (field === 'kind') query.status = undefined
  void router.replace({ name: RouteName.tasks, query })
}
</script>

<template>
  <div v-if="isDesktop && (selectedRun || route.query.run)" :class="{ 'transcode-setup': selectedRun?.kind === 'transcode' }">
    <PageHeading :title="selectedRun?.kind === 'draft' ? '剪映草稿任务' : '制作任务详情'">
      <a-space wrap>
        <TranscodeActions
          v-if="selectedRun?.kind === 'transcode' && selectedRun.state === 'working'"
          :state="selectedRun.state"
          :pause-state="selectedRun.pauseState"
          :busy="!!pendingAction"
          :loading="pendingAction?.id === selectedRun.id && !pendingAction.dramaId"
          @control="(action) => manageTranscode(selectedRun!, action)"
        />
        <RouteButton :to="{ name: RouteName.tasks, query: { kind } }">返回任务记录</RouteButton>
      </a-space>
    </PageHeading>
    <a-alert v-if="submitError || production.runsError" show-icon type="error" :message="submitError || production.runsError" />
    <ProductionResults
      v-if="selectedRun"
      :key="selectedRun.id"
      :run="selectedRun"
      :actions-busy="!!pendingAction"
      :retry-blocked="working"
      :acting-drama-id="pendingAction?.dramaId"
      @open="openOutput"
      @control-transcode="(dramaId, action) => manageTranscode(selectedRun!, action, dramaId)"
      @retry-transcode="(dramaId) => manageTranscode(selectedRun!, 'retry', dramaId)"
    />
    <a-empty v-else description="正在读取任务，或该任务已不可用" />
  </div>
  <div v-else-if="isDesktop && route.query.task">
    <PageHeading :title="selectedTask ? (selectedTask.job ? '单项生图详情' : selectedTask.kind === 'reverse' ? '剧本反推详情' : '首版素材生成详情') : '任务详情'"
      :description="selectedTask?.title">
      <a-space wrap>
        <RouteButton :to="{ name: RouteName.tasks, query: { ...route.query, task: undefined } }">返回任务记录</RouteButton>
        <RouteButton v-if="selectedTask?.dramaId" type="primary"
          :to="{ name: RouteName.scriptFactoryDetail, params: { dramaId: selectedTask.dramaId },
            query: { tab: selectedTask.kind === 'reverse' ? 'analysis' : 'source-assets', episode: selectedTask.episode, job: selectedTask.job?.id } }">
          {{ selectedTask.kind === 'reverse' ? '直达分集反推' : selectedTask.job ? '直达素材验收' : '直达项目素材' }}
        </RouteButton>
      </a-space>
    </PageHeading>
    <RemakeTaskDetails v-if="selectedTask && (selectedTask.kind === 'reverse' || selectedTask.kind === 'source-assets')"
      :kind="selectedTask.kind" :label="selectedTask.label" :color="selectedTask.color" :workflow="selectedTask.workflow"
      :job="selectedTask.job" :related-jobs="relatedAssetJobs" />
    <a-empty v-else :description="remakeError || '正在读取任务，或该任务已不可用'" />
  </div>
  <div v-else-if="currentTranscode.length" class="transcode-setup">
    <PageHeading title="转码任务" :description="'本次转码共 ' + currentTranscode.length + ' 部剧'">
      <a-space wrap>
        <RouteButton :to="{ name: RouteName.tasks, query: { kind: 'transcode' } }">查看转码记录</RouteButton>
      </a-space>
    </PageHeading>
    <a-card class="workbench-panel transcode-setup-card">
      <a-alert
        v-if="!isDesktop"
        show-icon
        type="info"
        message="原型预览 · 模拟排队"
      />
      <a-alert v-if="submitError || production.runsError" show-icon type="error" :message="submitError || production.runsError" />
      <SelectedDramaList :dramas="currentTranscode" paginated />
      <a-button v-if="isDesktop" type="primary" :loading="submitting" :disabled="working" @click="startTranscode">开始转码</a-button>
    </a-card>
  </div>
  <PageHeading v-else title="任务中心" description="查看制作进度、处理异常和领取成果。" />
  <a-card v-if="!currentTranscode.length && !route.query.run && !route.query.task" class="workbench-panel task-list-panel">
    <div class="task-list-toolbar">
      <div class="task-filters">
        <div class="task-filter">
          <label for="task-kind-filter">任务类型</label>
          <a-select
            id="task-kind-filter"
            allow-clear
            placeholder="全部"
            :options="kindOptions"
            :value="kind"
            @change="filter('kind', $event)"
          />
        </div>
        <div class="task-filter">
          <label for="task-status-filter">任务状态</label>
          <a-select
            id="task-status-filter"
            allow-clear
            placeholder="全部"
            :options="statusOptions"
            :value="status"
            @change="filter('status', $event)"
          />
        </div>
      </div>
      <span class="task-count" aria-live="polite">共 {{ isDesktop ? realRows.length : rows.length }} 个任务</span>
    </div>
    <a-alert v-if="isDesktop && (submitError || production.runsError || remakeError)" show-icon type="error" :message="submitError || production.runsError || remakeError" />
    <a-table v-if="isDesktop" :data-source="realRows" row-key="id" :pagination="false" size="middle">
      <a-table-column title="任务">
        <template #default="{ record }">
          {{ record.title }}<span v-if="record.summary" class="task-id">{{ record.summary }}</span>
        </template>
      </a-table-column>
      <a-table-column title="类型">
        <template #default="{ record }">{{ taskLabels[record.kind as keyof typeof taskLabels] }}</template>
      </a-table-column>
      <a-table-column title="状态">
        <template #default="{ record }">
          <a-tag :color="record.color">
            <span class="status-dot"></span>{{ record.label }}
          </a-tag>
        </template>
      </a-table-column>
      <a-table-column title="更新时间">
        <template #default="{ record }">
          <span class="mono updated-at">{{ record.updatedAt ? new Date(record.updatedAt).toLocaleString('zh-CN') : '—' }}</span>
        </template>
      </a-table-column>
      <a-table-column title="操作" align="right">
        <template #default="{ record }">
          <a-space :size="4" wrap>
            <TranscodeActions
              v-if="record.run?.kind === 'transcode'"
              :state="record.run.state"
              :pause-state="record.run.pauseState"
              :retryable="canRetryRun(record.run)"
              :busy="!!pendingAction"
              :retry-blocked="working"
              :loading="pendingAction?.id === record.id"
              @control="(action) => manageTranscode(record.run, action)"
              @retry="manageTranscode(record.run, 'retry')"
            />
            <RouteButton v-if="record.run" :to="{ name: RouteName.tasks, query: { kind: record.kind, run: record.id } }" type="link" size="small">查看详情</RouteButton>
            <RouteButton v-else :to="{ name: RouteName.tasks, query: { ...route.query, task: record.id } }"
              type="link" size="small">查看详情</RouteButton>
          </a-space>
        </template>
      </a-table-column>
      <template #emptyText><a-empty description="没有符合当前筛选条件的本机任务" /></template>
    </a-table>
    <a-table v-else :data-source="rows" row-key="id" :pagination="false" size="middle">
      <a-table-column title="任务">
        <template #default="{ record }">
          <span class="task-name">{{ record.title }}</span>
          <span class="task-id mono">{{ record.id }}</span>
        </template>
      </a-table-column>
      <a-table-column title="类型">
        <template #default="{ record }">
          <span class="task-kind">{{ taskKindLabels[record.kind as keyof typeof taskKindLabels] }}</span>
        </template>
      </a-table-column>
      <a-table-column title="状态">
        <template #default="{ record }">
          <a-tag :color="taskStatusColors[record.status as keyof typeof taskStatusColors]">
            <span class="status-dot"></span>{{ record.status }}
          </a-tag>
        </template>
      </a-table-column>
      <a-table-column title="处理概况" data-index="summary" />
      <a-table-column title="更新时间">
        <template #default="{ record }">
          <span class="mono updated-at">{{ taskUpdatedAt[record.id as string] }}</span>
        </template>
      </a-table-column>
      <a-table-column title="操作" align="right">
        <template #default="{ record }">
          <RouteButton
            :to="{ name: RouteName.taskProgress, params: { taskId: record.id }, query: route.query }"
            :aria-label="'查看详情：' + record.title"
            type="link"
            size="small"
            class="task-details-link"
          >
            查看详情 <RightOutlined aria-hidden="true" />
          </RouteButton>
        </template>
      </a-table-column>
      <template #emptyText><a-empty description="没有符合当前筛选条件的任务" /></template>
    </a-table>
  </a-card>
</template>

<style scoped lang="scss">
.transcode-setup {
  display: flex;
  flex-direction: column;
  height: 100%;

  > .page-heading { flex-shrink: 0; }
  > :deep(.ant-alert) { flex-shrink: 0; margin-bottom: var(--sp-3); }
}

.transcode-setup-card,
.transcode-setup-card > :deep(.ant-card-body) {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-height: 0;
}

.transcode-setup-card > :deep(.ant-card-body) {
  gap: var(--sp-4);

  &::before,
  &::after { display: none; }
}

.transcode-setup-card :deep(.ant-alert),
.transcode-setup-card :deep(.ant-btn-primary) {
  flex-shrink: 0;
}

@media (max-height: 760px) {
  .transcode-setup > .page-heading { margin-bottom: var(--sp-3); }

  .transcode-setup-card > :deep(.ant-card-body) {
    gap: var(--sp-3);
    padding: var(--sp-3);
  }
}

.task-list-panel {
  overflow: hidden;
}

.task-list-panel > :deep(.ant-card-body) {
  padding: 0;
}

.task-list-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--sp-3);
  padding: var(--sp-3) var(--panel-padding);
  border-bottom: 1px solid var(--line);
}

.task-filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sp-3) var(--sp-4);
}

.task-filter {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  font-size: 13px;
  color: var(--ink-500);

  :deep(.ant-select) {
    width: 128px;
  }

  :deep(.ant-select-selection-placeholder) {
    color: var(--ink-500);
  }
}

.task-count,
.task-id {
  font-size: 12px;
  color: var(--ink-500);
}

.task-name,
.task-id {
  display: block;
}

.task-name,
.task-id,
.task-kind,
.updated-at {
  white-space: nowrap;
}

.task-name {
  font-weight: 600;
}

.updated-at {
  color: var(--ink-500);
}

.task-details-link {
  padding-inline: 0;
  color: var(--info);
  font-weight: 600;
}

.task-list-panel :deep(.ant-table table) {
  th,
  td {
    padding: var(--sp-2) var(--sp-3);
    border-bottom-color: var(--line);
  }

  th:first-child,
  td:first-child {
    padding-inline-start: var(--panel-padding);
  }

  th:last-child,
  td:last-child {
    padding-inline-end: var(--panel-padding);
  }

  th {
    background: var(--surface-alt);
    color: var(--ink-500);
    font-size: 12px;
    white-space: nowrap;
  }

  tbody tr:last-child td {
    border-bottom: 0;
  }

  .ant-tag {
    margin-inline-end: 0;
  }
}

:root[data-material='softglass'] .task-list-panel :deep(.ant-table table) {
  th,
  td {
    padding: 12px var(--sp-3);
  }

  th {
    padding-block: 11px;
    border-start-start-radius: 0;
    border-start-end-radius: 0;
    background: rgb(255 255 255 / 4.5%);
    color: var(--ink-400);
    font-weight: 500;
  }
}

:root[data-material='softglass'][data-scheme='light'] .task-list-panel :deep(.ant-table table) th {
  background: rgb(20 32 44 / 3.5%);
  color: var(--ink-500);
}
</style>
