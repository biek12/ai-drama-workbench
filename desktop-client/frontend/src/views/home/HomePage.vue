<script setup lang="ts">
import {
  BellOutlined,
  CaretRightOutlined,
  ClockCircleOutlined,
  FolderOpenOutlined,
  SafetyCertificateOutlined,
  ThunderboltOutlined,
  WalletOutlined,
} from '@ant-design/icons-vue'
import { computed, onMounted, ref, watch } from 'vue'
import type { ServiceNotice, Wallet } from '../../../../shared/licensing'
import {
  productionStateColors,
  productionStateLabels,
  runProgress,
  transcodeStateLabel,
  type ProductionRun,
} from '../../../../shared/production'
import { formatAIBalance, licenseRequest, licenseStateLabels } from '../../api/licensing'
import { useLicenseStore } from '../../stores/license'
import { usePreferencesStore } from '../../stores/preferences'
import { usePreviewStore } from '../../stores/preview'
import { useProductionStore } from '../../stores/production'
import PageHeading from '../../components/PageHeading.vue'
import RouteButton from '../../components/RouteButton.vue'
import { demoTasks, taskKindLabels, taskProgressColors, taskStatusColors } from '../../demo/tasks'
import { RouteName } from '../../router/names'

/** 展示用时长（按任务编号），逐位对齐的等宽时间码 */
const taskDurations: Record<string, string> = {
  'DEMO-001': '00:42:18',
  'DEMO-002': '01:18:30',
  'DEMO-003': '00:56:04',
}

function parseDurationHours(clock: string): number {
  const [h = 0, m = 0, s = 0] = clock.split(':').map(Number)
  return (h * 3600 + m * 60 + s) / 3600
}

const auth = useLicenseStore()
const preferences = usePreferencesStore()
const preview = usePreviewStore()
const production = useProductionStore()
const workDir = computed(() => preferences.snapshot?.values.workDir.trim() || '')
const workDirName = computed(() => workDir.value ? workDir.value.split(/[/\\]/).filter(Boolean).at(-1) || workDir.value : '尚未设置')
const wallets = ref<Wallet[]>([])
const walletError = ref(false)
const notices = ref<ServiceNotice[]>([])
const notice = ref<ServiceNotice>()
const noticeError = ref(false)
const noticeLoading = ref(false)
const noticeDetailLoading = ref(false)
let noticeDetailGeneration = 0
let generation = 0
let noticeGeneration = 0

async function loadWallets(): Promise<void> {
  if (!auth.authorization || preview.active) return
  const current = ++generation
  walletError.value = false
  wallets.value = []
  try {
    const result = await licenseRequest('controller/quota/wallets')
    if (current === generation) wallets.value = result
  } catch {
    if (current === generation) walletError.value = true
  }
}

function loadRuns(): void {
  if (!auth.authorization || preview.active) return
  void production.readRuns()
}

onMounted(() => {
  void loadWallets()
  loadRuns()
})
watch(() => auth.authorization?.license.license_id, () => {
  void loadWallets()
  loadRuns()
})

async function loadNotices(): Promise<void> {
  const current = ++noticeGeneration
  notices.value = []
  closeNotice()
  noticeError.value = false
  noticeLoading.value = false
  if (!auth.authorization || preview.active) return
  noticeLoading.value = true
  try {
    const result = await licenseRequest('controller/app/notices')
    if (current === noticeGeneration) notices.value = result
  } catch {
    if (current === noticeGeneration) noticeError.value = true
  } finally {
    if (current === noticeGeneration) noticeLoading.value = false
  }
}

function closeNotice(): void {
  noticeDetailGeneration++
  notice.value = undefined
  noticeDetailLoading.value = false
}

async function openNotice(item: ServiceNotice): Promise<void> {
  const current = ++noticeDetailGeneration
  notice.value = item
  noticeDetailLoading.value = true
  try {
    const detail = await licenseRequest('controller/app/notice', { notice_id: item.notice_id })
    if (current === noticeDetailGeneration) notice.value = detail
  } catch {
    // The list already includes the plain text fallback.
  } finally {
    if (current === noticeDetailGeneration) noticeDetailLoading.value = false
  }
}
onMounted(() => {
  void loadNotices()
  void preferences.load().catch(() => undefined)
})
watch(() => auth.authorization?.license.license_id, loadNotices)

const pendingTasks = demoTasks.filter((task) => task.status !== '已完成')
const demoTotalHours = Object.values(taskDurations).reduce((sum, clock) => sum + parseDurationHours(clock), 0).toFixed(1)
const weeklyTaskCount = computed(() => {
  if (preview.active) return demoTasks.length
  const weekAgo = Date.now() - 7 * 86_400_000
  return production.runs.filter((run) => {
    const time = Date.parse(run.updatedAt)
    return Number.isFinite(time) && time >= weekAgo
  }).length
})
const weeklyTaskMeta = computed(() => preview.active ? `${demoTasks.length} 项演示任务` : `累计 ${production.runs.length} 项任务`)
const episodeSummary = computed(() => {
  let done = 0
  let total = 0
  for (const run of production.runs) {
    for (const drama of run.dramas) {
      total += drama.episodes.length
      done += drama.episodes.filter((episode) => episode.state === 'succeeded').length
    }
  }
  return { done, total }
})
const recentRuns = computed(() =>
  [...production.runs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 5),
)

function runTitle(run: ProductionRun): string {
  return run.dramas.map((drama) => drama.name).join('、') || '制作任务'
}

function runStatusLabel(run: ProductionRun): string {
  return run.kind === 'transcode' ? transcodeStateLabel(run.state, run.pauseState) : productionStateLabels[run.state]
}

function runProgressColor(run: ProductionRun): string {
  if (run.state === 'failed') return 'var(--danger)'
  if (run.state === 'partial') return 'var(--amber)'
  if (run.state === 'succeeded') return 'var(--monitor)'
  return 'var(--signal)'
}
</script>

<template>
  <PageHeading title="首页" :description="preview.active ? `共 ${demoTasks.length} 个任务，${pendingTasks.length} 个待关注。` : undefined">
    <RouteButton v-if="preview.active || auth.active" :to="{ name: RouteName.scriptFactory }" type="primary" size="large">
      <template #icon><CaretRightOutlined /></template>
      开始重制
    </RouteButton>
  </PageHeading>

  <div class="section-space">
    <section class="workbench-grid home-overview" aria-label="工作台概览">
      <a-card size="small" class="overview-card panel-strip panel-signal">
        <div class="overview-top">
          <span class="overview-label">授权状态</span>
          <span class="overview-spark" aria-hidden="true"><SafetyCertificateOutlined /></span>
        </div>
        <div class="overview-value">
          {{ preview.active ? '预览会话' : auth.authorization ? licenseStateLabels[auth.authorization.license.state] : '无授权' }}
        </div>
        <div class="overview-foot">
          <RouterLink :to="{ name: RouteName.accountLicense }">查看授权</RouterLink>
        </div>
      </a-card>
      <a-card v-for="wallet in wallets" :key="wallet.wallet_id" size="small" class="overview-card panel-strip panel-amber">
        <div class="overview-top">
          <span class="overview-label">AI 余额</span>
          <span class="overview-spark" aria-hidden="true"><WalletOutlined /></span>
        </div>
        <a-statistic :value="formatAIBalance(wallet.available)" />
        <div class="overview-foot">
          <RouterLink :to="{ name: RouteName.accountWallet }">查看额度</RouterLink>
        </div>
      </a-card>
      <a-card v-if="walletError" size="small" class="overview-card panel-strip">
        <div class="overview-top">
          <span class="overview-label">额度余额</span>
          <span class="overview-spark" aria-hidden="true"><WalletOutlined /></span>
        </div>
        <a-space>暂时无法获取<a-button size="small" @click="loadWallets">刷新</a-button></a-space>
      </a-card>
      <a-card size="small" class="overview-card panel-strip">
        <div class="overview-top">
          <span class="overview-label">工作目录</span>
          <span class="overview-spark" aria-hidden="true"><FolderOpenOutlined /></span>
        </div>
        <div class="overview-value overview-path" :title="workDir || undefined">{{ workDirName }}</div>
        <div class="overview-foot">
          <RouterLink :to="{ name: workDir ? RouteName.scriptFactory : RouteName.settingsPaths }">
            {{ workDir ? '前往剧本逆向工厂' : '前往设置目录' }}
          </RouterLink>
        </div>
      </a-card>
      <a-card size="small" class="overview-card panel-strip">
        <div class="overview-top">
          <span class="overview-label">本周任务</span>
          <span class="overview-spark" aria-hidden="true"><ThunderboltOutlined /></span>
        </div>
        <div class="overview-value mono">{{ weeklyTaskCount }}</div>
        <div class="overview-foot">
          <span class="overview-note">{{ weeklyTaskMeta }}</span>
          <RouterLink :to="{ name: RouteName.tasks }">任务中心</RouterLink>
        </div>
      </a-card>
      <a-card size="small" class="overview-card panel-strip">
        <div class="overview-top">
          <span class="overview-label">{{ preview.active ? '渲染时长' : '本周处理' }}</span>
          <span class="overview-spark" aria-hidden="true"><ClockCircleOutlined /></span>
        </div>
        <div class="overview-value mono">
          <template v-if="preview.active">{{ demoTotalHours }}<span class="overview-unit">h</span></template>
          <template v-else>{{ episodeSummary.done }}<span class="overview-unit">集</span></template>
        </div>
        <div class="overview-foot">
          <span class="overview-note">
            {{ preview.active ? `${demoTasks.length} 项任务耗时` : episodeSummary.total ? `共 ${episodeSummary.total} 集` : '暂无分集记录' }}
          </span>
          <RouterLink :to="{ name: RouteName.tasks }">查看详情</RouterLink>
        </div>
      </a-card>
    </section>

    <a-card v-if="preview.active" title="待处理任务" class="workbench-panel task-queue-card">
      <template #extra><RouterLink :to="{ name: RouteName.tasks }">全部任务</RouterLink></template>
      <div class="task-rows">
        <div
          v-for="task in pendingTasks"
          :key="task.id"
          class="task-row"
        >
          <div class="task-row-main">
            <div class="task-row-title">
              <RouterLink :to="{ name: RouteName.taskProgress, params: { taskId: task.id } }">{{ task.title }}</RouterLink>
              <a-tag class="task-kind-tag">{{ taskKindLabels[task.kind] }}</a-tag>
              <a-tag :color="taskStatusColors[task.status]">
                <span class="status-dot"></span>{{ task.status }}
              </a-tag>
            </div>
            <div class="task-row-desc">{{ task.summary }}</div>
          </div>
          <div class="task-row-duration">
            <span class="duration-label">时长</span>
            <span class="mono">{{ taskDurations[task.id] }}</span>
          </div>
          <div class="task-row-progress">
            <a-progress
              :percent="task.progress"
              :stroke-color="taskProgressColors[task.status]"
              status="normal"
              :show-info="false"
              :aria-label="task.title + '的处理进度'"
              :aria-valuenow="task.progress"
              size="small"
            />
          </div>
          <RouteButton :to="{ name: RouteName.taskProgress, params: { taskId: task.id } }" size="small" class="task-row-action">
            查看任务
          </RouteButton>
        </div>
      </div>
    </a-card>

    <a-card v-else-if="recentRuns.length" title="近期任务" class="workbench-panel task-queue-card">
      <template #extra><RouterLink :to="{ name: RouteName.tasks }">全部任务</RouterLink></template>
      <div class="task-rows">
        <div
          v-for="run in recentRuns"
          :key="run.id"
          class="task-row"
        >
          <div class="task-row-main">
            <div class="task-row-title">
              <RouterLink :to="{ name: RouteName.tasks, query: { kind: run.kind, run: run.id } }">{{ runTitle(run) }}</RouterLink>
              <a-tag class="task-kind-tag">{{ taskKindLabels[run.kind] }}</a-tag>
              <a-tag :color="run.pauseState === 'paused' ? 'default' : productionStateColors[run.state]">
                <span class="status-dot"></span>{{ runStatusLabel(run) }}
              </a-tag>
            </div>
            <div class="task-row-desc">{{ new Date(run.updatedAt).toLocaleString('zh-CN') }}</div>
          </div>
          <div class="task-row-duration">
            <span class="duration-label">剧目</span>
            <span class="mono">{{ run.dramas.length }} 部</span>
          </div>
          <div class="task-row-progress">
            <a-progress
              :percent="runProgress(run)"
              :stroke-color="runProgressColor(run)"
              status="normal"
              :show-info="false"
              :aria-label="runTitle(run) + '的处理进度'"
              :aria-valuenow="runProgress(run)"
              size="small"
            />
          </div>
          <RouteButton :to="{ name: RouteName.tasks, query: { kind: run.kind, run: run.id } }" size="small" class="task-row-action">
            查看任务
          </RouteButton>
        </div>
      </div>
    </a-card>

    <a-card title="服务公告" class="workbench-panel announcements">
      <a-alert v-if="noticeError" type="warning" show-icon message="暂时无法获取公告">
        <template #action><a-button size="small" @click="loadNotices">重试</a-button></template>
      </a-alert>
      <a-list v-else-if="noticeLoading || notices.length" :data-source="notices" :loading="noticeLoading">
        <template #renderItem="{ item }">
          <a-list-item>
            <a-list-item-meta :description="item.summary">
              <template #title><a-button type="link" @click="openNotice(item)">{{ item.title }}</a-button></template>
            </a-list-item-meta>
          </a-list-item>
        </template>
      </a-list>
      <div v-else class="announcements-empty">
        <div class="announcements-orb" aria-hidden="true"><BellOutlined /></div>
        <div class="announcements-copy">
          <div class="announcements-title">暂无服务公告</div>
          <div class="announcements-sub">平台通知与维护公告会显示在这里</div>
        </div>
      </div>
    </a-card>
    <a-modal :open="Boolean(notice)" :title="notice?.title" :footer="null" width="min(760px, calc(100vw - 32px))" @cancel="closeNotice">
      <a-spin :spinning="noticeDetailLoading">
        <div v-if="notice?.body_html" class="notice-body" v-html="notice.body_html" />
        <p v-else class="notice-body notice-plain">{{ notice?.body }}</p>
      </a-spin>
    </a-modal>
  </div>
</template>

<style scoped lang="scss">
.notice-body {
  max-height: 65vh;
  overflow: auto;
  overflow-wrap: anywhere;
}

.notice-body :deep(ul) { list-style: disc; padding-inline-start: 1.5em; }
.notice-body :deep(ol) { list-style: decimal; padding-inline-start: 1.5em; }
.notice-body :deep(pre) { white-space: pre-wrap; }
.notice-plain { white-space: pre-wrap; }

.home-overview {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
}

.overview-card {
  border-radius: var(--radius-md);

  > :deep(.ant-card-body) {
    display: grid;
    gap: var(--sp-2);
    padding: var(--sp-4) var(--sp-5);
  }

  :deep(.ant-statistic-content),
  .overview-value {
    font-size: 26px;
    font-weight: 700;
    line-height: 32px;
  }

  .overview-unit {
    margin-inline-start: 2px;
    font-size: 15px;
    font-weight: 600;
    color: var(--ink-500);
  }

  .overview-path {
    font-size: 20px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  :deep(.ant-statistic-content-suffix) {
    margin-inline-start: var(--sp-2);
    color: var(--ink-500);
    font-size: 13px;
    font-weight: 500;
  }
}

.overview-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
}

.overview-spark {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--radius-sm);
  background: var(--surface-alt);
  color: var(--ink-400);
  font-size: 12px;
}

.overview-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
}

.overview-label,
.overview-note,
.overview-card a {
  font-size: 12px;
}

.overview-label,
.overview-card a {
  font-weight: 600;
}

.overview-label,
.overview-note {
  color: var(--ink-500);
}

.task-queue-card {
  overflow: hidden;
}

.task-queue-card > :deep(.ant-card-body) {
  padding: 0;
}

.task-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto 100px auto;
  align-items: center;
  gap: 16px;
  padding: 14px var(--panel-padding);
  border-bottom: 1px solid var(--line);
  transition: background 0.16s ease;

  &:last-child {
    border-bottom: 0;
  }

  &:hover,
  &:focus-within {
    background: var(--surface-alt);
  }
}

.task-row-main {
  min-width: 0;
}

.task-row-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-weight: 600;
  color: var(--ink-900);

  a {
    color: var(--ink-900);

    &:hover {
      color: var(--info);
    }
  }

  :deep(.ant-tag) {
    margin-inline-end: 0;
  }
}

.task-row-desc {
  margin-top: 3px;
  font-size: 13px;
  color: var(--ink-500);
}

.task-row-duration {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 13px;
  color: var(--ink-500);
  white-space: nowrap;

  .duration-label {
    color: var(--ink-500);
  }

  .mono {
    color: var(--ink-800);
    font-weight: 600;
  }
}

.task-row-progress {
  width: 100%;
}

.task-row-action {
  white-space: nowrap;
}

.announcements-empty {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
  padding: var(--sp-1) 0;
  color: var(--ink-500);
}

.announcements-orb {
  display: grid;
  place-items: center;
  flex: none;
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: var(--surface-alt);
  color: var(--ink-400);
  font-size: 22px;
}

.announcements-copy {
  display: grid;
  gap: 2px;
}

.announcements-title {
  color: var(--ink-700);
  font-size: 13px;
  font-weight: 500;
}

.announcements-sub {
  color: var(--ink-400);
  font-size: 12px;
}

@media (max-width: 1050px) {
  .task-row {
    grid-template-columns: minmax(0, 1fr) auto 72px auto;
    gap: var(--sp-3);
  }
}
</style>
