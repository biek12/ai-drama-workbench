<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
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
import { mediaRequest } from '../../../api/media'
import { errorMessage } from '../../../api/settings'
import {
  canRetryTranscode, productionStateColors, productionStateLabels, transcodeOrder, transcodeStateLabel,
  type ProductionRun, type TranscodeControl,
} from '../../../../../shared/production'

const route = useRoute()
const router = useRouter()
const production = useProductionStore()
const isDesktop = ipcMode !== 'mock'
const kindOptions = Object.entries(taskKindLabels).map(([value, label]) => ({ label, value }))
const kind = computed(() => typeof route.query.kind === 'string' ? route.query.kind : undefined)
const status = computed(() => typeof route.query.status === 'string' ? route.query.status : undefined)
const statusOptions = computed(() => {
  if (!isDesktop) return Object.keys(taskStatusColors).map((value) => ({ label: value, value }))
  const labels = new Set(kind.value === 'transcode' ? [] : Object.values(productionStateLabels))
  if (!kind.value || kind.value === 'transcode') {
    for (const label of ['失败', '部分成功', '转码中', '正在暂停', '已暂停', '待转码', '已完成']) labels.add(label)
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

const realRows = computed(() => production.runs
  .filter((run) =>
    (!kind.value || run.kind === kind.value) && (!status.value || taskLabel(run) === status.value),
  )
  .sort((a, b) => transcodeOrder(a.state, a.pauseState) - transcodeOrder(b.state, b.pauseState)),
)
const selectedRun = computed(() => production.runs.find(({ id }) => id === route.query.run))
const working = computed(() => production.runs.some(({ state }) => state === 'waiting' || state === 'working'))
const submitError = ref('')
const submitting = ref(false)
const pendingAction = ref<{ id: string; dramaId?: string }>()

let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  if (!isDesktop) return
  void production.readRuns()
  timer = setInterval(() => void production.readRuns(), 1250)
})
onUnmounted(() => clearInterval(timer))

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
  <a-card v-if="!currentTranscode.length && !route.query.run" class="workbench-panel task-list-panel">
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
    <a-alert v-if="isDesktop && (submitError || production.runsError)" show-icon type="error" :message="submitError || production.runsError" />
    <a-table v-if="isDesktop" :data-source="realRows" row-key="id" :pagination="false" size="middle">
      <a-table-column title="任务">
        <template #default="{ record }">{{ record.dramas.map((drama: { name: string }) => drama.name).join('、') }}</template>
      </a-table-column>
      <a-table-column title="类型">
        <template #default="{ record }">{{ taskKindLabels[record.kind as keyof typeof taskKindLabels] }}</template>
      </a-table-column>
      <a-table-column title="状态">
        <template #default="{ record }">
          <a-tag :color="record.pauseState === 'paused' ? 'default' : productionStateColors[record.state as keyof typeof productionStateColors]">
            <span class="status-dot"></span>{{ taskLabel(record) }}
          </a-tag>
        </template>
      </a-table-column>
      <a-table-column title="更新时间">
        <template #default="{ record }">
          <span class="mono updated-at">{{ new Date(record.updatedAt).toLocaleString('zh-CN') }}</span>
        </template>
      </a-table-column>
      <a-table-column title="操作" align="right">
        <template #default="{ record }">
          <a-space :size="4" wrap>
            <TranscodeActions
              v-if="record.kind === 'transcode'"
              :state="record.state"
              :pause-state="record.pauseState"
              :retryable="canRetryRun(record)"
              :busy="!!pendingAction"
              :retry-blocked="working"
              :loading="pendingAction?.id === record.id"
              @control="(action) => manageTranscode(record, action)"
              @retry="manageTranscode(record, 'retry')"
            />
            <RouteButton :to="{ name: RouteName.tasks, query: { kind: record.kind, run: record.id } }" type="link" size="small">查看详情</RouteButton>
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
