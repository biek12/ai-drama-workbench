<script setup lang="ts">
import { DownOutlined, FolderOpenOutlined, PlayCircleOutlined, ReloadOutlined, RightOutlined } from '@ant-design/icons-vue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { draftDefaultEpisodes, draftMaxEpisodes, type DraftCloudQuote, type DraftCloudSelection, type DraftDrama, type DraftTarget } from '../../../../../shared/production'
import { mediaRequest } from '../../../api/media'
import { formatAIBalance } from '../../../api/licensing'
import { errorMessage } from '../../../api/settings'
import PageHeading from '../../../components/PageHeading.vue'
import RouteButton from '../../../components/RouteButton.vue'
import { findDemoTask } from '../../../demo/tasks'
import { RouteName } from '../../../router/names'
import { formatMediaSize, useProductionStore } from '../../../stores/production'
import { ipcMode } from '../../../utils/ipcRenderer'
import SelectedDramaList from '../SelectedDramaList.vue'
import ProductionResults from '../ProductionResults.vue'

const route = useRoute()
const props = defineProps<{ dramaId?: string; preferredOutputId?: string }>()
const production = useProductionStore()
const isPreview = ipcMode === 'mock'
const target = ref<DraftTarget>()
const dramas = ref<DraftDrama[]>([])
const selected = ref(new Map<string, Set<string>>())
const expanded = ref(new Set<string>())
const showAll = ref(false)
const deepProcessing = ref(false)
const speechToText = ref(false)
const showPlan = ref(false)
const loading = ref(false)
const targetBusy = ref(false)
const targetError = ref('')
const inputsError = ref('')
const submitError = ref('')
const submitting = ref(false)
const pendingCloud = ref<DraftCloudSelection>()
const cloudQuote = ref<DraftCloudQuote>()
const quoteError = ref('')
const runId = ref('')
const run = computed(() => production.runs.find(({ id }) => id === runId.value))
const running = computed(() => submitting.value || production.runs.some(({ state }) => state === 'waiting' || state === 'working'))
const sourceRun = computed(() => production.runs.find(({ id }) => id === route.query.fromRun))
const sourceIds = computed(() => new Set(sourceRun.value?.dramas.filter(({ id }) => !route.query.drama || id === route.query.drama)
  .flatMap(({ draftInputId }) => draftInputId ? [draftInputId] : []) ?? []))
const sourceTask = computed(() => findDemoTask(route.query.fromTask))
const scope = computed(() => {
  if (route.query.fromTask) return new Set(sourceTask.value ? [sourceTask.value.title] : [])
  if (route.query.fromRun) return new Set(sourceRun.value?.dramas.filter(({ id }) => !route.query.drama || id === route.query.drama).map(({ name }) => name) ?? [])
  const action = production.operation
  return new Set(action?.action === 'draft' ? action.dramas.flatMap(({ name, outputTitle }) => [name, outputTitle].filter(Boolean)) : [])
})

function matchesScope(drama: DraftDrama): boolean {
  if (sourceIds.value.size) return sourceIds.value.has(drama.id)
  return scope.value.has(drama.name) || scope.value.has(drama.sourceName ?? '') || scope.value.has(drama.outputTitle ?? '')
}

const visible = computed(() => props.dramaId || showAll.value || !scope.value.size ? dramas.value : dramas.value.filter(matchesScope))
const plan = computed(() => visible.value.flatMap((drama) => {
  const episodes = drama.episodes.filter(({ name }) => selected.value.get(drama.id)?.has(name))
  return episodes.length ? [{ ...drama, outputTitle: '', episodes }] : []
}))
const episodeCount = computed(() => plan.value.reduce((count, drama) => count + drama.episodes.length, 0))
const targetReady = computed(() => !!target.value?.directoryExists)
const returnTo = computed(() => sourceRun.value ? { name: RouteName.tasks, query: { kind: 'transcode', run: sourceRun.value.id } } : sourceTask.value
  ? { name: RouteName.taskOutput, params: { taskId: sourceTask.value.id }, query: { kind: route.query.kind, status: route.query.status } }
  : { name: RouteName.transcode })

function setDrama(drama: DraftDrama, checked: boolean): void {
  selected.value.set(drama.id, new Set(checked ? drama.episodes.slice(0, draftDefaultEpisodes).map(({ name }) => name) : []))
}

function setEpisode(drama: DraftDrama, name: string, checked: boolean): void {
  const names = new Set(selected.value.get(drama.id))
  if (checked && names.size < draftMaxEpisodes) names.add(name)
  if (!checked) names.delete(name)
  selected.value.set(drama.id, names)
}

function toggleExpanded(id: string): void {
  if (expanded.value.has(id)) expanded.value.delete(id)
  else expanded.value.add(id)
}

async function loadInputs(): Promise<void> {
  if (loading.value) return
  loading.value = true
  inputsError.value = ''
  try {
    const next = props.dramaId ? (await production.readDrama(props.dramaId))?.outputs ?? []
      : await mediaRequest('controller/jianying/findInputs')
    const preferred = next.find(({ id }) => id === props.preferredOutputId) ?? next[0]
    const nextSelection = new Map<string, Set<string>>()
    for (const drama of next) {
      const saved = selected.value.get(drama.id)
      const autoSelect = props.dramaId ? drama.id === preferred?.id : matchesScope(drama)
      const names = saved
        ? drama.episodes.map(({ name }) => name).filter((name) => saved.has(name))
        : autoSelect ? drama.episodes.slice(0, draftDefaultEpisodes).map(({ name }) => name) : []
      nextSelection.set(drama.id, new Set(names))
    }
    selected.value = nextSelection
    dramas.value = next
  } catch (error) {
    inputsError.value = errorMessage(error)
  } finally {
    loading.value = false
  }
}

async function loadTarget(action: 'getTarget' | 'rescanTarget' | 'pickDraftDirectory' = 'getTarget'): Promise<void> {
  if (targetBusy.value) return
  targetBusy.value = true
  targetError.value = ''
  try {
    const next = await mediaRequest(`controller/jianying/${action}`)
    if (next) target.value = next
  } catch (error) {
    targetError.value = errorMessage(error)
  } finally {
    targetBusy.value = false
  }
}

async function startDraft(dramas = plan.value.map(({ id, episodes }) => ({ id, episodes: episodes.map(({ name }) => name) }))) {
  if (isPreview) { showPlan.value = true; return }
  if (running.value || !targetReady.value) return
  if (deepProcessing.value || speechToText.value) {
    pendingCloud.value = { dramas, deepProcessing: deepProcessing.value, speechToText: speechToText.value }
    quoteError.value = ''
    return
  }
  submitting.value = true
  submitError.value = ''
  try {
    const started = await mediaRequest('controller/production/startDraft', { dramas, deepProcessing: false })
    runId.value = started.id
    await production.readRuns()
  } catch (error) {
    submitError.value = errorMessage(error)
  } finally {
    submitting.value = false
  }
}

async function advanceCloudDraft() {
  if (!pendingCloud.value || submitting.value) return
  submitting.value = true
  quoteError.value = ''
  try {
    if (cloudQuote.value) {
      const started = await mediaRequest('controller/production/startQuotedDraft', { id: cloudQuote.value.id })
      cloudQuote.value = undefined
      pendingCloud.value = undefined
      runId.value = started.id
      await production.readRuns()
    } else {
      const quote = await mediaRequest('controller/production/quoteDraft', pendingCloud.value)
      if (!live) {
        await mediaRequest('controller/production/discardDraftQuote', { id: quote.id })
        return
      }
      cloudQuote.value = quote
    }
  } catch (error) { quoteError.value = errorMessage(error) }
  finally { submitting.value = false }
}

function closeCloudDraft() {
  if (submitting.value) return
  const id = cloudQuote.value?.id
  cloudQuote.value = undefined
  pendingCloud.value = undefined
  if (id) void mediaRequest('controller/production/discardDraftQuote', { id }).catch(() => undefined)
}

async function openOutput(dramaId: string, episode: string) {
  submitError.value = ''
  try {
    await mediaRequest('controller/production/openOutput', { id: runId.value, dramaId, episode })
  } catch (error) { submitError.value = errorMessage(error) }
}

let timer: ReturnType<typeof setInterval> | undefined
let live = true
onMounted(async () => {
  void loadTarget()
  if (!isPreview) await production.readRuns()
  if (!live) return
  await loadInputs()
  if (!live) return
  if (!isPreview) {
    runId.value = production.runs.find(({ kind, dramas: results }) => kind === 'draft' &&
      (!props.dramaId || results.some(({ id }) => dramas.value.some((drama) => drama.id === id))))?.id ?? ''
    timer = setInterval(() => void production.readRuns(), 1250)
  }
})
onUnmounted(() => { live = false; clearInterval(timer); closeCloudDraft() })
</script>

<template>
  <PageHeading v-if="!dramaId" title="制作工程图" description="选择已转码的分集，生成可在剪映中编辑的草稿。">
    <a-space wrap>
      <RouteButton :to="returnTo">{{ sourceTask || sourceRun ? '返回任务结果' : '返回剧目管理' }}</RouteButton>
      <RouteButton v-if="!isPreview" :to="{ name: RouteName.tasks, query: { kind: 'draft' } }">查看草稿任务</RouteButton>
    </a-space>
  </PageHeading>

  <div class="section-space">
    <a-card class="draft-target" :body-style="{ padding: '16px' }">
      <div class="draft-target-header">
        <div>
          <h2><FolderOpenOutlined aria-hidden="true" /> 剪映草稿目录</h2>
          <p v-if="target?.directory" class="draft-directory" :title="target.directory">{{ target.directory }}</p>
          <p v-else>{{ targetBusy ? '正在检测剪映环境…' : '未找到草稿目录，请选择剪映使用的草稿文件夹。' }}</p>
        </div>
        <a-space wrap>
          <a-button :disabled="targetBusy" @click="loadTarget('pickDraftDirectory')">选择目录</a-button>
          <a-button :loading="targetBusy" @click="loadTarget('rescanTarget')">重新检测</a-button>
        </a-space>
      </div>
      <div v-if="target" class="draft-target-status">
        <a-tag :color="target.executable ? 'success' : 'warning'" :title="target.executable ?? undefined">
          {{ target.executable ? (target.version ? '剪映专业版 ' + target.version : '已找到剪映 · 版本未识别') : '未检测到剪映专业版' }}
        </a-tag>
        <span v-if="target.directoryExists">{{ target.directorySource === 'detected' ? '已自动识别草稿目录' : target.directorySource === 'default' ? '使用工作台默认目录' : '使用已配置目录' }}</span>
        <span v-else-if="target.directory">已配置目录不可用，请重新选择。</span>
      </div>
      <a-alert v-if="targetError" type="warning" show-icon :message="targetError" />
    </a-card>

    <section class="draft-list" aria-labelledby="draft-list-heading">
      <header class="draft-list-head">
        <div>
          <h2 id="draft-list-heading">选择成片分集</h2>
          <p>勾选剧目默认选前 {{ draftDefaultEpisodes }} 集。展开后可自由调整，每部最多 {{ draftMaxEpisodes }} 集。</p>
        </div>
        <a-button :loading="loading" @click="loadInputs">
          <template #icon><ReloadOutlined /></template>
          重新扫描成片
        </a-button>
      </header>
      <div v-if="!dramaId && scope.size" class="draft-scope">
        <span>{{ showAll ? '全部成片' : '从上一级带入的剧目' }}</span>
        <a-button type="link" size="small" @click="showAll = !showAll">{{ showAll ? '只看带入剧目' : '查看全部成片' }}</a-button>
      </div>
      <a-alert v-if="inputsError" type="error" show-icon :message="inputsError" />
      <a-spin :spinning="loading" tip="正在扫描成片">
        <div v-if="visible.length" class="draft-table-wrap">
          <table class="draft-table" aria-label="成片分集">
            <thead><tr><th scope="col">剧目 / 分集</th><th scope="col">集数 / 大小</th></tr></thead>
            <tbody>
              <template v-for="drama in visible" :key="drama.id">
                <tr class="draft-drama">
                  <th scope="row">
                    <div class="draft-row">
                      <a-checkbox
                        :aria-label="'选择剧目 ' + drama.name"
                        :checked="!!selected.get(drama.id)?.size"
                        :disabled="loading"
                        @update:checked="setDrama(drama, $event)"
                      />
                      <button type="button" class="draft-expand" :aria-expanded="expanded.has(drama.id)" @click="toggleExpanded(drama.id)">
                        <DownOutlined v-if="expanded.has(drama.id)" aria-hidden="true" />
                        <RightOutlined v-else aria-hidden="true" />
                        <span>{{ drama.name }}</span>
                      </button>
                    </div>
                  </th>
                  <td>{{ selected.get(drama.id)?.size ?? 0 }} / {{ drama.episodes.length }} 集</td>
                </tr>
                <template v-if="expanded.has(drama.id)">
                  <tr v-for="episode in drama.episodes" :key="episode.name" class="draft-episode">
                    <th scope="row">
                      <a-checkbox
                        :checked="!!selected.get(drama.id)?.has(episode.name)"
                        :disabled="loading || (!selected.get(drama.id)?.has(episode.name) && (selected.get(drama.id)?.size ?? 0) >= draftMaxEpisodes)"
                        :aria-label="drama.name + ' · ' + episode.name"
                        @update:checked="setEpisode(drama, episode.name, $event)"
                      >{{ episode.name }}</a-checkbox>
                    </th>
                    <td>{{ episode.bytes !== null ? formatMediaSize(episode.bytes) : '—' }}</td>
                  </tr>
                </template>
              </template>
            </tbody>
          </table>
        </div>
        <a-empty
          v-else
          class="draft-empty"
          :description="loading ? '正在读取…' : dramaId || scope.size && !showAll ? '当前剧目暂无可用成片，请先完成转码' : '未找到可用成片'"
        >
          <RouteButton v-if="!loading" :to="{ name: RouteName.settingsPaths }">检查默认输出目录</RouteButton>
        </a-empty>
      </a-spin>
      <footer class="draft-footer">
        <div aria-live="polite">已选 <strong>{{ plan.length }}</strong> 部 · <strong>{{ episodeCount }}</strong> 集</div>
        <a-space wrap>
          <a-checkbox v-model:checked="deepProcessing" :disabled="running">深度去字幕</a-checkbox>
          <a-checkbox v-model:checked="speechToText" :disabled="running">云端识别对白</a-checkbox>
          <a-button type="primary" :loading="submitting" :disabled="running || !targetReady || !episodeCount || loading || targetBusy" @click="startDraft()">
            <template #icon><PlayCircleOutlined /></template>
            {{ isPreview ? '预览生成' : '开始生成' }}
          </a-button>
        </a-space>
      </footer>
    </section>
    <a-alert v-if="submitError || production.runsError" type="error" show-icon :message="submitError || production.runsError" />
    <ProductionResults v-if="run" :run="run" :locked="running" @open="openOutput" @retry="(id, name) => startDraft([{ id, episodes: [name] }])" />
  </div>

  <a-modal title="预览本次生成" :open="showPlan" :footer="null" @cancel="showPlan = false">
    <div class="section-space">
      <a-alert type="info" show-icon :message="deepProcessing || speechToText ? '已选择云端处理 · 仅预览' : '使用默认处理 · 仅预览'" />
      <SelectedDramaList :dramas="plan" />
    </div>
  </a-modal>
  <a-modal :title="cloudQuote ? '确认本次云端处理' : '准备云端报价'" :open="!!pendingCloud" :confirm-loading="submitting"
           :ok-text="cloudQuote ? '确认费用并生成' : '上传素材并获取报价'" :closable="!submitting" :mask-closable="!submitting"
           @ok="advanceCloudDraft" @cancel="closeCloudDraft">
    <div class="section-space">
      <a-alert v-if="quoteError" type="error" show-icon :message="quoteError" />
      <template v-if="cloudQuote">
        <p>以下为本批最高用量，报价有效至 {{ new Date(cloudQuote.expiresAt).toLocaleTimeString('zh-CN') }}。</p>
        <ul>
          <li v-for="line in cloudQuote.lines" :key="line.capability">
            {{ line.capability === 'erase' ? '去字幕' : '语音识别' }} · {{ line.count }} 集 · {{ formatAIBalance(line.amount) }}
          </li>
        </ul>
      </template>
      <template v-else>
        <p v-if="pendingCloud?.deepProcessing">深度去字幕将上传选中的成片视频。所用版本由后台设置。</p>
        <p v-if="pendingCloud?.speechToText">云端识别对白将上传从成片提取的音频。识别服务商由后台设置。</p>
        <p>素材先上传至工作台私有存储。你确认报价后，素材才会交给所选云服务处理并计量。</p>
      </template>
    </div>
  </a-modal>
</template>

<style scoped lang="scss">
.draft-target-header, .draft-list-head, .draft-scope, .draft-footer, .draft-row {
  display: flex;
  align-items: center;
  gap: var(--sp-3);
}

.draft-target-header, .draft-list-head, .draft-footer {
  justify-content: space-between;
  flex-wrap: wrap;
}

.draft-target h2, .draft-list h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}

.draft-target p, .draft-list-head p {
  margin: var(--sp-1) 0 0;
  color: var(--ink-500);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.draft-target-status {
  margin-block: var(--sp-2);
  color: var(--ink-500);
  font-size: 12px;
}

.draft-list {
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
}

.draft-list-head, .draft-footer { padding: var(--sp-4); }

.draft-scope {
  padding: 0 var(--sp-4) var(--sp-2);
  color: var(--ink-500);
  font-size: 13px;
}

.draft-table-wrap {
  max-height: clamp(230px, 52vh, 560px);
  overflow: auto;
  border-block: 1px solid var(--line);
}

.draft-table {
  width: 100%;
  border-spacing: 0;
  text-align: left;

  th, td { padding: var(--sp-2) var(--sp-4); }
  thead { position: sticky; top: 0; z-index: 1; background: var(--surface-alt); }
  thead th, td { color: var(--ink-500); font-size: 13px; }
  tr + tr > * { border-top: 1px solid var(--line); }
  th:nth-child(2), td { width: 112px; white-space: nowrap; }
}

.draft-expand {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;
  padding: var(--sp-1) 0;
  border: 0;
  background: transparent;
  color: var(--ink-900);
  text-align: left;
  cursor: pointer;
  overflow-wrap: anywhere;
}

.draft-episode {
  background: var(--surface-alt);
  th { padding-inline-start: calc(var(--sp-4) + 26px); font-weight: 400; }
}

.draft-empty { padding: var(--sp-4); }
.draft-footer { color: var(--ink-500); }
.draft-footer strong { color: var(--ink-900); }
</style>
