<script setup lang="ts">
import { ArrowLeftOutlined, ArrowRightOutlined, PlayCircleOutlined, ReloadOutlined } from '@ant-design/icons-vue'
import { App } from 'ant-design-vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { MaterialContext, MaterialKind, MaterialPoster, MaterialRun, NovelAttribution, OverviewVersion, OverviewVersionKind, StoryboardEpisode } from '../../../../../shared/materials'
import { canRetryTranscode, productionStateColors, transcodeStateLabel, type DramaDetail } from '../../../../../shared/production'
import { materialRequest } from '../../../api/materials'
import { mediaRequest } from '../../../api/media'
import { errorMessage } from '../../../api/settings'
import RouteButton from '../../../components/RouteButton.vue'
import { RouteName } from '../../../router/names'
import { useLoadingStore } from '../../../stores/loading'
import { canUseDrama, formatMediaSize, useProductionStore } from '../../../stores/production'
import { ipcMode } from '../../../utils/ipcRenderer'
import MaterialsDialog from '../MaterialsDialog.vue'
import DraftPage from '../draft/DraftPage.vue'
import DramaOverview from './DramaOverview.vue'
import DramaNovelDialog from './DramaNovelDialog.vue'
import DramaVersionDialog from './DramaVersionDialog.vue'

const route = useRoute()
const router = useRouter()
const production = useProductionStore()
const pageLoading = useLoadingStore()
const { message } = App.useApp()
const isPreview = ipcMode === 'mock'
const dramaId = String(route.params.dramaId)
const detail = ref<DramaDetail | null>()
const context = ref<MaterialContext>()
const materials = ref<MaterialRun[]>([])
const storyboard = ref<StoryboardEpisode[]>([])
const materialDialog = ref<MaterialKind | 'title' | 'tools'>()
const versionDialog = ref<OverviewVersionKind>()
const novelDialog = ref(false)
const poster = ref<MaterialPoster | null>(null)
const posterLoading = ref(false)
const posterReload = ref(0)
const outputSelection = ref('latest')
const video = ref<{ episode: string; url?: string; error?: string }>()
const loading = ref(false)
const submitting = ref(false)
const error = ref('')
const actionError = ref('')
const materialsError = ref('')
const storyboardError = ref('')
let timer: number | undefined
let titleRevision = 0
let overviewRevision = 0
const posterVersion = computed(() => materials.value.find(({ kind, state }) => kind === 'poster' && state === 'done')?.id)

const tab = computed(() => route.query.tab === 'draft' || route.query.tab === 'storyboard' ? route.query.tab : 'episodes')
const transcodes = computed(() => production.runs.flatMap((run) => {
  if (run.kind !== 'transcode') return []
  const result = run.dramas.find(({ id }) => id === dramaId)
  return result ? [{ run, result }] : []
}))
const latest = computed(() => transcodes.value[0])
const output = computed(() => {
  if (outputSelection.value !== 'latest') return detail.value?.outputs.find(({ id }) => id === outputSelection.value)
  return latest.value
    ? detail.value?.outputs.find(({ id }) => id === latest.value?.result.draftInputId)
    : detail.value?.outputs.at(-1)
})
const current = computed(() => outputSelection.value === 'latest' ? latest.value
  : transcodes.value.find(({ result }) => result.draftInputId === output.value?.id))
const locked = computed(() => submitting.value || production.runs.some(({ state }) => state === 'working' || state === 'waiting'))
const retryable = computed(() => current.value && canRetryTranscode(current.value.result))
const outputOptions = computed(() => [
  { value: 'latest', label: '最新制作状态' },
  ...(detail.value?.outputs.map(({ id, name }) => ({ value: id, label: name })) ?? []),
])
const rows = computed(() => {
  const outputs = new Map(output.value?.episodes.map((episode) => [episode.name, episode]))
  const taskItems = current.value?.result.episodes ?? []
  const names = [...new Set([...taskItems.map(({ name }) => name), ...outputs.keys()])]
  const attempts = new Map(taskItems.map((episode) => [episode.name, episode]))
  const sourceRows = !names.length
  return (sourceRows ? detail.value?.drama.episodes.map(({ name }) => name) ?? [] : names).map((name, index) => {
    const result = attempts.get(name)
    const artifact = outputs.get(name)
    const state = result?.state ?? (artifact ? 'succeeded' : current.value?.result.state)
    const status = state === 'succeeded' && !artifact ? '成片缺失' : state === 'succeeded' ? '可播放'
      : state === 'failed' ? '转码失败'
        : state ? transcodeStateLabel(state, current.value?.run.pauseState) : '待转码'
    return {
      name, number: index + 1, artifact, status, state,
      color: state === 'succeeded' && !artifact ? 'warning' : state && productionStateColors[state],
      note: result?.message || (sourceRows ? current.value?.result.message : undefined),
    }
  })
})
const storyOutput = computed(() => output.value ?? detail.value?.outputs.at(-1))
const storyRows = computed(() => {
  const episodes = storyOutput.value?.episodes ?? detail.value?.drama.episodes ?? []
  const progress = new Map(storyboard.value.filter(({ outputId }) => outputId === storyOutput.value?.id).map((item) => [item.episode, item]))
  return episodes.map(({ name }, index) => ({ name, number: index + 1, ...progress.get(name) }))
})
const storyDone = computed(() => storyRows.value.filter(({ state }) => state === 'done').length)
const storyLabels = { working: '分析中', done: '分析完成', failed: '分析失败' }
const columns = [
  { title: '集序', key: 'number', width: 75 }, { title: '分集文件', dataIndex: 'name', key: 'name', ellipsis: true },
  { title: '转码状态', key: 'status', width: 210 }, { title: '成片大小', key: 'size', width: 110 },
  { title: '操作', key: 'actions', width: 140 },
]
const storyColumns = [
  { title: '集序', key: 'number', width: 75 }, { title: '分集文件', key: 'name', dataIndex: 'name', ellipsis: true },
  { title: '制作进度', key: 'progress', width: 250 },
]

async function refresh(showProgress = false): Promise<void> {
  if (loading.value) return
  const finish = showProgress ? pageLoading.begin() : undefined
  loading.value = true
  const id = { dramaId }
  const initialTitleRevision = titleRevision
  const initialOverviewRevision = overviewRevision
  try {
    const [result, summary, history, progress] = await Promise.allSettled([
      production.readDrama(dramaId),
      materialRequest('controller/materials/inspect', id),
      materialRequest('controller/materials/list', id),
      materialRequest('controller/materials/storyboardProgress', id),
      production.readRuns(),
    ])
    if (result.status === 'fulfilled') {
      const next = result.value
      detail.value = next && detail.value && initialTitleRevision !== titleRevision
        ? { ...next, drama: { ...next.drama, outputTitle: detail.value.drama.outputTitle } }
        : next
      if (outputSelection.value !== 'latest' && !result.value?.outputs.some(({ id }) => id === outputSelection.value)) {
        outputSelection.value = 'latest'
      }
    }
    error.value = result.status === 'rejected' ? errorMessage(result.reason) : ''
    if (summary.status === 'fulfilled' && initialOverviewRevision === overviewRevision) context.value = summary.value
    if (history.status === 'fulfilled') materials.value = history.value
    materialsError.value = summary.status === 'rejected' ? errorMessage(summary.reason)
      : history.status === 'rejected' ? errorMessage(history.reason) : ''
    if (progress.status === 'fulfilled') storyboard.value = progress.value
    storyboardError.value = progress.status === 'rejected' ? errorMessage(progress.reason) : ''
  } finally {
    loading.value = false
    finish?.()
  }
}

watch([() => detail.value?.drama.id, posterVersion, posterReload], async ([id], _, onCleanup) => {
  if (!id) return
  let stale = false
  onCleanup(() => { stale = true })
  posterLoading.value = true
  try {
    const next = await materialRequest('controller/materials/previewPoster', { dramaId: id })
    if (!stale) poster.value = next
  } catch {
    // The rest of the overview is usable when a local cover cannot be read.
  } finally {
    if (!stale) posterLoading.value = false
  }
})

function refreshOverview() {
  posterReload.value += 1
  void refresh(true)
}

function titleSelected(title: string) {
  if (!detail.value) return
  titleRevision += 1
  detail.value = { ...detail.value, drama: { ...detail.value.drama, outputTitle: title } }
}

function versionApplied(kind: OverviewVersionKind, version: OverviewVersion) {
  if (kind === 'title') titleSelected(version.id === 'source' ? '' : version.label)
  if (kind === 'poster') posterReload.value += 1
  if (kind === 'synopsis' && context.value && version.text) {
    overviewRevision += 1
    context.value = { ...context.value, synopsis: { text: version.text, source: version.label, versionId: version.id } }
  }
}

function novelSaved(novel?: NovelAttribution) {
  overviewRevision += 1
  if (context.value) context.value = { ...context.value, novel }
}

async function openDirectory() {
  try { await materialRequest('controller/materials/openDramaDirectory', { dramaId }) }
  catch (cause) { void message.error(errorMessage(cause)) }
}

async function copyDirectory(path: string) {
  try {
    await navigator.clipboard.writeText(path)
    void message.success('已复制素材目录')
  } catch (cause) { void message.error(errorMessage(cause)) }
}

async function changeTab(key: string | number) {
  await router.replace({ query: { ...route.query, tab: key === 'episodes' ? undefined : String(key) } })
  if (key === 'storyboard' || key === 'episodes') void refresh(true)
}

async function play(episode: string) {
  if (!output.value) return
  video.value = { episode }
  const pending = video.value
  try {
    const url = await mediaRequest('controller/media/previewEpisode', { dramaId, outputId: output.value.id, episode })
    if (video.value === pending) video.value = { episode, url }
  } catch (cause) {
    if (video.value === pending) video.value = { episode, error: errorMessage(cause) }
  }
}

async function retry() {
  const task = current.value
  if (!task || !retryable.value || locked.value) return
  submitting.value = true
  actionError.value = ''
  try {
    await mediaRequest('controller/production/retryTranscode', { id: task.run.id, dramaId })
    outputSelection.value = 'latest'
    await production.readRuns(true)
    await refresh()
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    submitting.value = false
  }
}

function startTranscode() {
  const drama = detail.value?.drama
  if (drama && production.begin('transcode', [drama])) {
    void router.push({ name: RouteName.tasks, query: { kind: 'transcode', view: 'current' } })
  } else {
    actionError.value = '请在剧目管理重新扫描源素材后再转码'
  }
}

async function openMaterial(id: string) {
  actionError.value = ''
  try { await materialRequest('controller/materials/open', { id }) }
  catch (cause) { actionError.value = errorMessage(cause) }
}

async function reveal(name: string) {
  actionError.value = ''
  try { await materialRequest('controller/materials/revealQualification', { dramaId, name }) }
  catch (cause) { actionError.value = errorMessage(cause) }
}

function closeMaterials() {
  materialDialog.value = undefined
  void refresh()
}

onMounted(() => {
  void refresh(true)
  timer = window.setInterval(() => { if (!document.hidden) void refresh() }, 4000)
})
onUnmounted(() => window.clearInterval(timer))
</script>

<template>
  <div class="detail-navigation">
    <RouteButton :to="{ name: RouteName.transcode }"><ArrowLeftOutlined /> 返回剧目管理</RouteButton>
    <a-space wrap>
      <a-button v-if="detail" @click="materialDialog = 'tools'">更多制作材料</a-button>
      <a-button :loading="loading" @click="refreshOverview"><template #icon><ReloadOutlined /></template>刷新状态</a-button>
    </a-space>
  </div>
  <div class="section-space">
    <a-alert v-if="error || actionError" show-icon type="error" :message="error || actionError" />
    <a-spin v-if="!detail && loading" />
    <a-empty v-else-if="detail === null" description="找不到这条剧目记录" />
    <template v-else-if="detail">
      <DramaOverview :detail="detail" :context="context" :runs="materials" :poster="poster" :poster-loading="posterLoading"
        @generate="materialDialog = $event" @open="openMaterial" @reveal="reveal" @versions="versionDialog = $event"
        @novel="novelDialog = true" @open-directory="openDirectory" @copy-directory="copyDirectory" />
      <a-alert v-if="materialsError" show-icon type="warning" :message="materialsError" />
      <a-tabs :active-key="tab" class="detail-tabs" @change="changeTab">
        <a-tab-pane key="episodes" tab="剧集">
          <section class="detail-panel">
            <header class="panel-heading">
              <div>
                <h2>剧集列表</h2>
                <p>源素材 {{ detail.drama.episodes.length }} 集 · 当前版本 {{ output?.episodes.length ?? 0 }} 集成片</p>
              </div>
              <a-space wrap>
                <a-select v-if="detail.outputs.length" v-model:value="outputSelection" :options="outputOptions"
                  aria-label="转码成片版本" class="version-select" />
                <a-button v-if="!current && !output" type="primary" :disabled="!detail.drama.available || !canUseDrama(detail.drama)" @click="startTranscode">开始转码</a-button>
              </a-space>
            </header>
            <a-alert v-if="production.runsError" type="warning" show-icon :message="production.runsError" class="panel-alert" />
            <a-alert v-if="current?.result.state === 'failed' && !current.result.episodes.length" type="error" show-icon
              :message="current.result.message || '转码失败，请重新转码'" class="panel-alert">
              <template v-if="retryable" #action>
                <a-button size="small" danger :disabled="locked || isPreview" :loading="submitting" @click="retry">重新转码</a-button>
              </template>
            </a-alert>
            <a-table :columns="columns" :data-source="rows" row-key="name" size="small"
              :pagination="{ pageSize: 12, showSizeChanger: false }" :locale="{ emptyText: '暂无剧集' }">
              <template #bodyCell="{ column, record }">
                <span v-if="column.key === 'number'" class="mono">{{ String(record.number).padStart(2, '0') }}</span>
                <template v-else-if="column.key === 'status'">
                  <a-tag :color="record.color">{{ record.status }}</a-tag>
                  <span v-if="record.note" class="row-note" :title="record.note">{{ record.note }}</span>
                </template>
                <span v-else-if="column.key === 'size'">{{ record.artifact?.bytes != null ? formatMediaSize(record.artifact.bytes) : '—' }}</span>
                <template v-else-if="column.key === 'actions'">
                  <a-button v-if="record.artifact" type="link" size="small" @click="play(record.name)">
                    <template #icon><PlayCircleOutlined /></template>播放
                  </a-button>
                  <a-button v-if="record.state === 'failed' && retryable" type="link" size="small" danger
                    :loading="submitting" :disabled="locked || isPreview" title="使用当前转码设置重新处理这部剧，生成新版本" @click="retry">重新转码</a-button>
                  <RouteButton v-else-if="record.state === 'failed' && current?.result.retryRunId"
                    :to="{ name: RouteName.tasks, query: { kind: 'transcode', run: current.result.retryRunId } }" type="link" size="small">查看重试</RouteButton>
                </template>
              </template>
            </a-table>
          </section>
        </a-tab-pane>
        <a-tab-pane key="draft" tab="剪映草稿">
          <DraftPage :drama-id="dramaId" :preferred-output-id="output?.id" />
        </a-tab-pane>
        <a-tab-pane key="storyboard" tab="分镜演算台">
          <section class="detail-panel">
            <header class="panel-heading">
              <div>
                <h2>分集制作进度</h2>
                <p>{{ storyOutput ? storyOutput.name + ' · ' : '' }}{{ storyDone }} / {{ storyRows.length }} 集已完成分镜分析</p>
              </div>
              <RouteButton type="primary" :to="{ name: RouteName.storyboardWorkbench, params: { dramaId }, query: { output: storyOutput?.id } }">
                打开演算台 <ArrowRightOutlined />
              </RouteButton>
            </header>
            <a-alert v-if="storyboardError" class="panel-alert" type="warning" show-icon :message="storyboardError" />
            <a-table :columns="storyColumns" :data-source="storyRows" row-key="name" size="small"
              :pagination="{ pageSize: 12, showSizeChanger: false }" :locale="{ emptyText: '暂无剧集' }">
              <template #bodyCell="{ column, record }">
                <span v-if="column.key === 'number'" class="mono">{{ String(record.number).padStart(2, '0') }}</span>
                <template v-else-if="column.key === 'progress'">
                  <a-tag :color="record.state === 'done' ? 'success' : record.state === 'working' ? 'processing' : record.state === 'failed' ? 'error' : undefined">
                    {{ record.state ? storyLabels[record.state as keyof typeof storyLabels] : storyOutput ? '待分析' : '等待转码' }}
                  </a-tag>
                  <span v-if="record.videos" class="row-note">
                    已生成 {{ record.videos.completed }} 个镜头视频
                    <template v-if="record.videos.working"> · {{ record.videos.working }} 个生成中</template>
                    <template v-if="record.videos.failed"> · {{ record.videos.failed }} 个失败</template>
                  </span>
                </template>
              </template>
            </a-table>
          </section>
        </a-tab-pane>
      </a-tabs>
    </template>
  </div>
  <MaterialsDialog v-if="materialDialog && detail" :dramas="[detail.drama]"
    :initial-kind="materialDialog === 'tools' ? undefined : materialDialog" @title-selected="titleSelected" @close="closeMaterials" />
  <DramaVersionDialog v-if="versionDialog && detail" :drama="detail.drama" :kind="versionDialog"
    @applied="versionApplied" @close="versionDialog = undefined" />
  <DramaNovelDialog v-if="novelDialog" :drama-id="dramaId" :novel="context?.novel"
    @saved="novelSaved" @close="novelDialog = false" />
  <a-modal :open="!!video" :title="video?.episode" :width="840" :footer="null" destroy-on-close @cancel="video = undefined">
    <a-alert v-if="video?.error" type="warning" show-icon :message="video.error" />
    <video v-else-if="video?.url" :src="video.url" class="episode-video" controls autoplay playsinline
      @error="video = { episode: video.episode, error: '无法播放此成片，请检查文件或重新转码' }" />
    <a-spin v-else />
  </a-modal>
</template>

<style scoped>
.detail-navigation { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--sp-2); margin-bottom: var(--sp-4); }
.detail-tabs { min-width: 0; }
.detail-tabs :deep(.ant-tabs-nav) { margin-bottom: var(--sp-3); }
.detail-tabs :deep(.ant-tabs-tab) { padding-inline: var(--sp-2); }
.detail-panel { min-width: 0; overflow: hidden; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); }
.panel-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--sp-3); padding: var(--sp-4) var(--sp-5); }
.panel-heading h2 { margin: 0; font-size: 16px; }
.panel-heading p { margin: var(--sp-1) 0 0; color: var(--ink-500); font-size: 13px; }
.panel-alert { margin: 0 var(--sp-4) var(--sp-3); }
.version-select { min-width: 160px; }
.row-note { display: block; overflow: hidden; color: var(--ink-500); text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
.episode-video { display: block; width: 100%; max-height: 65vh; background: var(--media-background); }
</style>
