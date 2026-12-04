<script setup lang="ts">
import { AimOutlined, FolderOpenOutlined, PictureOutlined, PlusOutlined, ReloadOutlined, StarOutlined } from '@ant-design/icons-vue'
import { App, Drawer as ADrawer, Image as AImage, Segmented as ASegmented } from 'ant-design-vue'
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { assetBindingKey, assetKinds, assetSummary } from '../../../../shared/personal-assets'
import type { AssetAngle, AssetDetail, AssetDraft, AssetGeneration, AssetGenerationMode, AssetImageSlot, AssetKind, AssetOperations, AssetPolishQuote, AssetVersion, PersonalAsset, ProjectAssetBinding } from '../../../../shared/personal-assets'
import PageHeading from '../../components/PageHeading.vue'
import RouteButton from '../../components/RouteButton.vue'
import { assetRequest } from '../../api/personal-assets'
import { materialRequest } from '../../api/materials'
import { errorMessage } from '../../api/settings'
import { importPreviewImage } from '../../mock/personal-assets'
import { RouteName } from '../../router/names'
import { ipcMode } from '../../utils/ipcRenderer.js'
import { useRemakeLibrary } from './useRemakeLibrary'

const { dramas, load, readError } = useRemakeLibrary()
const { message, modal } = App.useApp()
const route = useRoute()
const fromDrama = typeof route.query.drama === 'string' ? route.query.drama : undefined
const fromRole = typeof route.query.role === 'string' ? route.query.role : undefined
const isPreview = ipcMode === 'mock'
const types = (Object.entries(assetKinds) as [AssetKind, (typeof assetKinds)[AssetKind]][])
  .map(([value, { label }]) => ({ value, label }))
const assets = ref<PersonalAsset[]>([])
const jobs = ref<AssetGeneration[]>([])
const projectTitles = ref<Record<string, string>>({})
const category = ref<AssetKind | 'all'>('all')
const busy = ref(false)
const loading = ref(false)
const error = ref('')
const keyword = ref('')
const filter = ref<'all' | 'ready' | 'draft'>('all')
const selected = ref<AssetDetail>()
const uses = ref<ProjectAssetBinding[]>([])
const useError = ref('')
const useLoading = ref(false)
const fileInput = ref<HTMLInputElement>()
let pendingImport: { asset: AssetVersion; angle: AssetImageSlot | 'sheet' } | undefined
const editing = ref<AssetDetail>()
const editOpen = ref(false)
const draft = reactive<AssetDraft>({ kind: 'person', name: '', description: '' })
const polishQuote = ref<{ quote: AssetPolishQuote; source: AssetDraft; submitted: boolean }>()
const polishOpen = ref(false)
const polishing = ref(false)
let editorVersion = 0
const bindOpen = ref(false)
const bindTarget = reactive({ dramaId: '', roleName: '' })
const composeOpen = ref(false)
const compose = reactive({ dramaId: '', roleName: '', faceId: '', costumeId: '' })
const preparing = ref<AssetOperations['controller/assets/quote'][0]>()
const quote = ref<AssetGeneration>()
const toolbarRef = ref<HTMLElement>()
const toolbarFloating = ref(false)
let scrollArea: HTMLElement | null = null
let timer: number | undefined
let polling = false
let mounted = true

const results = computed(() => assets.value.filter((asset) =>
  (category.value === 'all' || asset.kind === category.value) &&
  (filter.value === 'all' || asset.reviewed === (filter.value === 'ready')) &&
  (asset.name + ' ' + asset.description).toLocaleLowerCase().includes(keyword.value.trim().toLocaleLowerCase())))
const counters = computed(() => Object.fromEntries(types.map(({ value }) => [value, assets.value.filter(({ kind }) => kind === value).length])))
const categoryOptions = computed(() => [
  { value: 'all', label: `全部 ${assets.value.length}` },
  ...types.map(({ value, label }) => ({ value, label: `${label} ${counters.value[value] ?? 0}` })),
])
const dramaOptions = computed(() => dramas.value.filter(({ available }) => available)
  .map(({ id, name, outputTitle }) => ({ value: id, label: projectTitles.value[id] || outputTitle.trim() || name })))
const dramaName = (id?: string) => id ? dramaOptions.value.find(({ value }) => value === id)?.label || projectTitles.value[id] : undefined
const bindingOptions = computed(() => selected.value?.projectId
  ? dramaOptions.value.filter(({ value }) => value === selected.value?.projectId) : dramaOptions.value)
const faces = computed(() => assets.value.filter(({ kind, viewCount }) => kind === 'face' && viewCount > 0))
const costumes = computed(() => assets.value.filter(({ kind, reviewed }) => kind === 'costume' && reviewed))
const optionFor = (asset: PersonalAsset) => ({ value: asset.id, label: asset.name + ' · v' + asset.version })
const chosenFace = computed(() => faces.value.find(({ id }) => id === compose.faceId))
const chosenCostume = computed(() => costumes.value.find(({ id }) => id === compose.costumeId))
const historical = computed(() => Boolean(selected.value && assets.value.some((asset) =>
  asset.id === selected.value?.id && asset.version > selected.value.version)))
const labels = { quoted: '待确认报价', working: '生成中', awaiting_review: '待验收', succeeded: '已生成', failed: '失败', canceled: '已取消' }
const price = (micros: number) => (micros / 1_000_000).toLocaleString('zh-CN', { maximumFractionDigits: 6 })
const reference = ({ id, version }: AssetVersion): AssetVersion => ({ id, version })
const generationLabel = (mode?: AssetGenerationMode) => mode === 'portrait' ? '人物形象照' : '三视图'
const scriptLink = (dramaId: string) => ({ name: RouteName.scriptFactoryDetail, params: { dramaId }, query: { tab: 'assets' } })
const canGenerate = computed(() => !!selected.value && !!(selected.value.description.trim() || selected.value.cover))
const readyLabel = (asset: PersonalAsset) => asset.reviewed ? (asset.kind === 'face' ? '已核对' : '可用于剧本')
  : asset.viewCount === 3 ? '待核对' : asset.cover ? '素材待补齐' : '草稿 · 待添加素材'
const requestMode = computed(() => preparing.value && 'mode' in preparing.value ? preparing.value.mode : undefined)
const selectedJob = computed(() => jobs.value.find(({ target }) => !!target && target.id === selected.value?.id))
const generating = computed(() => selectedJob.value?.state === 'working')
const visibleProjectJobs = (projectJobs: AssetGeneration[]) => projectJobs.filter(({ state, projectId }) =>
  (!fromDrama || projectId === fromDrama) && state !== 'quoted' && state !== 'canceled')

async function refresh() {
  if (loading.value) return
  loading.value = true
  try {
    const [data, projectJobs] = await Promise.all([
      assetRequest('controller/assets/list', null),
      assetRequest('controller/assets/projectJobs', {}),
    ])
    if (!mounted) return
    assets.value = data.assets
    jobs.value = [...visibleProjectJobs(projectJobs), ...data.jobs]
    error.value = ''
  } catch (cause) {
    if (mounted) error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function perform(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  try { await action() }
  catch (cause) { if (mounted) void message.error(errorMessage(cause)) }
  finally { busy.value = false }
}

function updateAsset(asset: AssetDetail) {
  selected.value = asset
  const item = assetSummary(asset)
  const previous = assets.value.find(({ id }) => id === item.id)
  if (!previous || previous.version <= item.version) assets.value = [item, ...assets.value.filter(({ id }) => id !== item.id)]
}

function upsertJob(job: AssetGeneration) {
  if (!mounted) return
  jobs.value = [job, ...jobs.value.filter(({ id }) => id !== job.id)]
}

async function poll() {
  if (polling || busy.value || loading.value || !mounted) return
  polling = true
  let changed = false
  const viewing = selected.value
  let completed: AssetVersion | undefined
  try {
    const projectJobs = await assetRequest('controller/assets/projectJobs', {})
    if (!mounted) return
    if (!loading.value && !busy.value) jobs.value = [...visibleProjectJobs(projectJobs), ...jobs.value.filter(({ reviewRequired }) => !reviewRequired)]
    const pending = jobs.value.filter(({ state }) => state === 'working')
    for (const { id } of pending) {
      if (!mounted) return
      const result = await assetRequest('controller/assets/check', { id })
      upsertJob(result)
      changed ||= result.state === 'succeeded'
      if (viewing && result.result?.id === viewing.id && result.result.version > (completed?.version ?? viewing.version)) completed = result.result
    }
    if (completed && selected.value === viewing && !busy.value && mounted) {
      const asset = await assetRequest('controller/assets/read', completed)
      if (selected.value === viewing && !busy.value && mounted) updateAsset(asset)
    }
  } catch (cause) {
    if (mounted) error.value = errorMessage(cause)
  } finally {
    polling = false
    if (changed && mounted) await refresh()
  }
}

function newAsset() {
  editing.value = undefined
  Object.assign(draft, { kind: fromRole || category.value === 'all' ? 'person' : category.value, name: fromRole ?? '', description: '' })
  editOpen.value = true
}

function editAsset() {
  if (!selected.value) return
  editing.value = selected.value
  const { kind, name, description } = selected.value
  Object.assign(draft, { kind, name, description })
  editOpen.value = true
}

function sameDraft(source: AssetDraft) {
  return source.kind === draft.kind && source.name === draft.name && source.description === draft.description
}

function clearPolishQuote() {
  const pending = polishQuote.value
  polishOpen.value = false
  polishQuote.value = undefined
  if (pending && !pending.submitted) void assetRequest('controller/assets/discardPolish', pending.quote).catch(() => undefined)
}

async function preparePolish() {
  if (busy.value || polishing.value || !editOpen.value || !(draft.name.trim() || draft.description.trim())) return
  if (polishQuote.value && sameDraft(polishQuote.value.source)) {
    polishOpen.value = true
    return
  }
  clearPolishQuote()
  const version = editorVersion
  const source = { ...draft }
  polishing.value = true
  try {
    const quote = await assetRequest('controller/assets/quotePolish', source)
    if (!mounted || editorVersion !== version || !sameDraft(source)) {
      void assetRequest('controller/assets/discardPolish', quote).catch(() => undefined)
      return
    }
    polishQuote.value = { quote, source, submitted: false }
    polishOpen.value = true
  } catch (cause) {
    if (mounted && editorVersion === version) void message.error(errorMessage(cause))
  } finally {
    if (editorVersion === version) polishing.value = false
  }
}

async function submitPolish() {
  const pending = polishQuote.value
  if (!pending || polishing.value || !editOpen.value || !sameDraft(pending.source)) return
  pending.submitted = true
  polishing.value = true
  try {
    const result = await assetRequest('controller/assets/polish', pending.quote)
    if (!mounted || polishQuote.value !== pending) return
    if (result.state === 'working') {
      void message.info('AI 仍在润色，可继续查看这次结果')
      return
    }
    clearPolishQuote()
    if (result.state === 'failed') {
      void message.error(result.message || 'AI 润色失败，请重试')
    } else if (sameDraft(pending.source)) {
      draft.description = result.description
    }
  } catch (cause) {
    if (mounted && polishQuote.value === pending) void message.error(errorMessage(cause))
  } finally {
    if (mounted) polishing.value = false
  }
}

function closePolish() {
  if (polishing.value) return
  if (polishQuote.value?.submitted) polishOpen.value = false
  else clearPolishQuote()
}

function saveAsset() {
  return perform(async () => {
    if (!draft.name.trim()) return
    const input = { kind: draft.kind, name: draft.name, description: draft.description }
    const asset = editing.value
      ? await assetRequest('controller/assets/edit', { ...reference(editing.value), name: input.name, description: input.description })
      : await assetRequest('controller/assets/create', input)
    editOpen.value = false
    updateAsset(asset)
    category.value = asset.kind
  })
}

function readAsset(input: AssetVersion) {
  return perform(async () => { selected.value = await assetRequest('controller/assets/read', reference(input)) })
}

function importView(angle: AssetImageSlot | 'sheet') {
  const asset = selected.value
  if (!asset) return
  if (isPreview) {
    pendingImport = { asset: reference(asset), angle }
    fileInput.value?.click()
    return
  }
  return perform(async () => {
    const result = await assetRequest('controller/assets/importView', { ...reference(asset), angle })
    if (result) updateAsset(result)
  })
}

function importPreview(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  const target = pendingImport
  input.value = ''
  pendingImport = undefined
  if (file && target) return perform(async () => { updateAsset(await importPreviewImage(target.asset, target.angle, file)) })
}

function generate(mode: AssetGenerationMode) {
  if (selected.value) preparing.value = { asset: reference(selected.value), mode }
}

let usageRequest = 0
async function readUsage(id = selected.value?.id) {
  const request = ++usageRequest
  useError.value = ''
  useLoading.value = !!id
  if (!id) { uses.value = []; return }
  try {
    const bindings = await assetRequest('controller/assets/usage', { id })
    if (request === usageRequest) uses.value = bindings
  } catch (cause) {
    if (request === usageRequest) useError.value = errorMessage(cause)
  } finally {
    if (request === usageRequest) useLoading.value = false
  }
}

function review() {
  const asset = selected.value
  if (!asset) return
  return perform(async () => { updateAsset(await assetRequest('controller/assets/review', reference(asset))) })
}

function startBind(binding?: ProjectAssetBinding) {
  if (!selected.value) return
  bindTarget.dramaId = binding?.dramaId ?? selected.value.projectId ?? (bindingOptions.value.some(({ value }) => value === fromDrama) ? fromDrama! : '')
  bindTarget.roleName = binding?.roleName ?? selected.value.roleName ?? fromRole ?? selected.value.name
  bindOpen.value = true
}

function bind() {
  const asset = selected.value
  if (!asset || asset.kind === 'face' || !bindTarget.dramaId) return
  const input = { ...reference(asset), dramaId: bindTarget.dramaId,
    roleName: asset.kind === 'person' ? asset.roleName ?? bindTarget.roleName.trim() : undefined }
  const key = assetBindingKey({ dramaId: input.dramaId, kind: asset.kind, name: asset.name, roleName: input.roleName, asset: input,
    projectSource: asset.projectSource })
  async function saveBinding(replaces?: AssetVersion) {
    const result = await assetRequest('controller/assets/bind', { ...input, replaces })
    bindOpen.value = false
    await readUsage()
    void message.success('已关联「' + (dramaName(result.dramaId) ?? '所选剧本') + '」')
  }
  return perform(async () => {
    const current = (await assetRequest('controller/assets/bindings', { dramaId: input.dramaId })).find((item) => assetBindingKey(item) === key)
    if (current && (current.asset.id !== asset.id || current.asset.version !== asset.version)) {
      modal.confirm({ title: '替换剧本中的资产？', content: `${current.name} v${current.asset.version} → ${asset.name} v${asset.version}`,
        okText: '确认替换', cancelText: '取消', onOk: () => perform(() => saveBinding(current.asset)) })
    } else await saveBinding()
  })
}

function removeUsage(binding: ProjectAssetBinding) {
  modal.confirm({ title: '解除剧本关联？', content: `${dramaName(binding.dramaId) ?? '该剧本'} · ${binding.roleName ?? binding.name}`,
    okText: '解除关联', cancelText: '取消', onOk: () => perform(async () => {
      const removed = await assetRequest('controller/assets/unbind', binding)
      await readUsage()
      if (!removed) throw new Error('引用已有变化，已刷新关联记录')
      void message.success('已解除关联')
    }) })
}

function startComposition() {
  Object.assign(compose, { dramaId: dramaOptions.value[0]?.value ?? '', roleName: '', faceId: faces.value[0]?.id ?? '', costumeId: costumes.value[0]?.id ?? '' })
  composeOpen.value = true
}

function composeRole() {
  if (!chosenFace.value || !chosenCostume.value || !compose.dramaId || !compose.roleName.trim()) return
  preparing.value = { composition: { dramaId: compose.dramaId, roleName: compose.roleName, face: reference(chosenFace.value), costume: reference(chosenCostume.value) } }
}

function prepareQuote() {
  const input = preparing.value
  if (!input) return
  return perform(async () => {
    const result = await assetRequest('controller/assets/quote', input)
    upsertJob(result)
    preparing.value = undefined
    composeOpen.value = false
    quote.value = result
  })
}

function submitQuote() {
  const id = quote.value?.id
  if (!id) return
  return perform(async () => {
    const result = await assetRequest('controller/assets/submit', { id })
    upsertJob(result)
    quote.value = undefined
    if (result.result) updateAsset(await assetRequest('controller/assets/read', result.result))
    if (result.state === 'failed') void message.error(result.error || '生成任务提交失败')
  })
}

function cancelQuote(id: string) {
  return perform(async () => {
    upsertJob(await assetRequest('controller/assets/cancel', { id }))
    if (quote.value?.id === id) quote.value = undefined
  })
}

watch(() => selected.value?.id, (id) => { uses.value = []; void readUsage(id) })
watch(editOpen, (open) => {
  editorVersion++
  if (!open) {
    clearPolishQuote()
    polishing.value = false
  }
}, { flush: 'sync' })

function updateToolbarFloating() {
  const top = scrollArea?.scrollTop ?? 0
  if (top > 48) toolbarFloating.value = true
  else if (top < 16) toolbarFloating.value = false
}

onMounted(() => {
  scrollArea = toolbarRef.value?.closest('.page-content') ?? null
  scrollArea?.addEventListener('scroll', updateToolbarFloating, { passive: true })
  updateToolbarFloating()
  void refresh()
  void load()
  void materialRequest('controller/materials/listPipelineTitles', undefined).then((titles) => {
    if (mounted) projectTitles.value = titles
  }).catch(() => undefined)
  const id = typeof route.query.asset === 'string' ? route.query.asset : ''
  const version = typeof route.query.version === 'string' ? Number(route.query.version) : undefined
  if (id) void perform(async () => { selected.value = await assetRequest('controller/assets/read', { id, version: Number.isSafeInteger(version) ? version : undefined }) })
  else if (route.query.create === 'person') newAsset()
  timer = window.setInterval(() => void poll(), 3500)
})
onUnmounted(() => {
  mounted = false
  scrollArea?.removeEventListener('scroll', updateToolbarFloating)
  clearPolishQuote()
  window.clearInterval(timer)
})
</script>

<template>
  <PageHeading title="素材资产库" description="准备人物形象照和三视图，核对后即可在剧本中按角色选用。">
    <a-space wrap>
      <a-button @click="startComposition"><AimOutlined aria-hidden="true" /> 合成剧内角色</a-button>
      <a-button type="primary" @click="newAsset"><PlusOutlined aria-hidden="true" /> 新建资产</a-button>
    </a-space>
  </PageHeading>

  <input v-if="isPreview" ref="fileInput" type="file" accept="image/png,image/jpeg" hidden @change="importPreview" />
  <div class="section-space">
    <a-alert v-if="isPreview" type="info" show-icon message="浏览器预览中的图片和关联仅保存在当前标签页。AI 生成请在桌面客户端操作。" />
    <a-alert v-if="readError" type="warning" show-icon :message="readError" />
    <div v-if="fromDrama" class="asset-context">
      <RouteButton type="link" size="small" :to="scriptLink(fromDrama)">返回剧本素材</RouteButton>
      <span v-if="fromRole" class="asset-meta">剧中角色 · {{ fromRole }}</span>
    </div>
    <a-alert v-if="error" type="warning" show-icon :message="error">
      <template #action><a-button size="small" @click="refresh">重试</a-button></template>
    </a-alert>
    <a-card class="workbench-panel">
      <div ref="toolbarRef" class="asset-toolbar" :class="{ 'is-floating': toolbarFloating }">
        <ASegmented v-model:value="category" :options="categoryOptions" aria-label="资产类别" />
        <a-space wrap>
          <a-select v-model:value="filter" aria-label="完成状态" class="asset-status-filter"
            :options="[{ value: 'all', label: '全部状态' }, { value: 'ready', label: '已核对' }, { value: 'draft', label: '待完善' }]" />
          <a-input-search v-model:value="keyword" class="asset-search" placeholder="搜索名称或设定" aria-label="搜索资产" allow-clear />
        </a-space>
      </div>
      <a-spin :spinning="loading">
        <a-empty v-if="!results.length" :description="keyword || filter !== 'all' ? '未找到匹配的资产' : '还没有此类资产'">
          <a-button v-if="!keyword && filter === 'all'" type="primary" @click="newAsset">新建资产</a-button>
        </a-empty>
        <div v-else class="asset-grid">
          <article v-for="asset in results" :key="asset.id" class="asset-card">
            <button class="asset-card-preview" type="button" :aria-label="'打开资产 ' + asset.name" @click="readAsset(asset)">
              <img v-if="asset.cover" class="asset-cover" :src="asset.cover" :alt="asset.name" />
              <span v-else class="asset-cover asset-placeholder"><FolderOpenOutlined aria-hidden="true" /></span>
            </button>
            <div class="asset-card-body">
              <div class="asset-line"><h3>{{ asset.name }}</h3><a-tag>v{{ asset.version }}</a-tag></div>
              <div class="asset-meta">{{ assetKinds[asset.kind].label }} · {{ asset.projectId ? (dramaName(asset.projectId) ?? '所属剧目') + '专属' : '跨剧复用' }}</div>
              <div class="asset-meta"><template v-if="asset.kind === 'person'">形象照 {{ asset.hasPortrait ? '已添加' : '待添加' }} · </template>三视图 {{ asset.viewCount }}/3</div>
              <div class="asset-line asset-card-actions">
                <a-tag :color="asset.reviewed ? 'success' : 'default'">{{ readyLabel(asset) }}</a-tag>
                <a-button size="small" @click="readAsset(asset)">{{ asset.cover ? '管理素材' : '添加素材' }}</a-button>
              </div>
            </div>
          </article>
        </div>
      </a-spin>
    </a-card>

    <a-card v-if="jobs.length" class="workbench-panel" title="AI 素材生成任务">
      <template #extra><a-button type="text" aria-label="刷新生成任务" @click="refresh"><ReloadOutlined /></a-button></template>
      <a-list :data-source="jobs" :pagination="jobs.length > 5 ? { pageSize: 5, size: 'small' } : false">
        <template #renderItem="{ item }">
          <a-list-item>
            <a-list-item-meta :title="item.name + ' · ' + generationLabel(item.mode)"
              :description="item.error || [dramaName(item.projectId), '¥ ' + price(item.amount)].filter(Boolean).join(' · ')" />
            <template #actions>
              <a-tag :color="item.state === 'failed' ? 'error' : item.state === 'working' ? 'processing' : 'default'">
                {{ item.state === 'working' && item.progress === 'queued' ? '排队中' : labels[item.state as AssetGeneration['state']] }}
              </a-tag>
              <a-button v-if="item.state === 'quoted'" size="small" @click="quote = item">查看报价</a-button>
              <a-button v-if="item.result" size="small" @click="readAsset(item.result)">查看生成结果</a-button>
              <RouteButton v-if="item.reviewRequired"
                :to="{ name: RouteName.tasks, query: { kind: 'source-assets', task: 'image:' + item.id } }" size="small">查看任务</RouteButton>
            </template>
          </a-list-item>
        </template>
      </a-list>
    </a-card>
  </div>

  <ADrawer :open="!!selected" width="min(860px, 100vw)" :title="selected?.name" @close="selected = undefined">
    <template #extra><a-button v-if="selected && !historical" :disabled="busy" @click="editAsset">编辑设定</a-button></template>
    <div v-if="selected" class="asset-detail">
      <a-space wrap>
        <a-tag>{{ assetKinds[selected.kind].label }}</a-tag><a-tag>v{{ selected.version }}</a-tag>
        <a-tag v-if="selected.projectId" color="processing">{{ dramaName(selected.projectId) ?? '所属剧目' }}专属 · {{ selected.roleName }}</a-tag>
        <a-tag :color="selected.reviewed ? 'success' : 'default'">{{ readyLabel(selected) }}</a-tag>
      </a-space>
      <p v-if="selected.description">{{ selected.description }}</p>
      <p v-if="selected.sources" class="asset-meta">
        来源：{{ selected.sources.face.name }} v{{ selected.sources.face.version }} ＋ {{ selected.sources.costume.name }} v{{ selected.sources.costume.version }}
      </p>
      <a-alert v-if="historical" type="info" show-icon message="正在查看历史版本，关联剧本仍使用各自选定的版本。">
        <template #action><a-button size="small" @click="readAsset(assets.find(({ id }) => id === selected?.id)!)">打开最新版</a-button></template>
      </a-alert>
      <a-alert v-if="selectedJob && (generating || selectedJob.state === 'quoted' || selectedJob.state === 'failed' || selectedJob.result && selectedJob.result.id !== selected.id)"
        :type="selectedJob.state === 'failed' ? 'warning' : 'info'" show-icon
        :message="generationLabel(selectedJob.mode) + ' · ' + labels[selectedJob.state]" :description="selectedJob.error">
        <template #action>
          <a-button v-if="selectedJob.state === 'quoted'" size="small" @click="quote = selectedJob">查看报价</a-button>
          <a-button v-if="selectedJob.result" size="small" @click="readAsset(selectedJob.result)">打开生成结果</a-button>
        </template>
      </a-alert>
      <section v-if="selected.kind === 'person'" class="asset-section portrait-section">
        <div class="angle-image portrait-image">
          <AImage v-if="selected.portrait" :src="selected.portrait" alt="人物形象照" />
          <PictureOutlined v-else class="asset-placeholder-icon" aria-hidden="true" />
        </div>
        <div class="asset-section-copy">
          <h3>人物形象照</h3>
          <p class="asset-meta">定妆参考，用于资产封面和分镜出图。建议使用清晰的单人全身照。</p>
          <a-space v-if="!historical" wrap>
            <a-button :disabled="busy" @click="importView('portrait')">{{ selected.portrait ? '更换形象照' : '上传形象照' }}</a-button>
            <a-button type="primary" ghost :disabled="isPreview || busy || generating || !canGenerate" @click="generate('portrait')">AI 生成形象照</a-button>
          </a-space>
        </div>
      </section>
      <section class="asset-section">
        <div class="asset-line">
          <h3>三视图 <span class="asset-meta">{{ selected.viewCount }}/3</span></h3>
          <a-space v-if="!historical" wrap>
            <a-button :disabled="busy" @click="importView('sheet')">上传三联图</a-button>
            <a-button type="primary" ghost :disabled="isPreview || busy || generating || !canGenerate" @click="generate('views')">AI 生成三视图</a-button>
          </a-space>
        </div>
        <p v-if="!historical" class="asset-meta">三联图按「{{ assetKinds[selected.kind].angles.join('、') }}」从左到右自动拆分。{{ !isPreview && !canGenerate ? '填写外观设定或先上传参考图，即可 AI 生成。' : '' }}</p>
        <div class="angle-grid">
          <figure v-for="(angle, index) in assetKinds[selected.kind].angles" :key="angle">
            <div class="angle-image">
              <AImage v-if="selected.views[index]" :src="selected.views[index]!" :alt="angle" />
              <span v-else class="asset-meta">待添加参考图</span>
            </div>
            <figcaption class="asset-line">
              <strong>{{ angle }}</strong>
              <a-button v-if="!historical" size="small" :disabled="busy" @click="importView(index as AssetAngle)">{{ selected.views[index] ? '更换' : '上传' }}</a-button>
            </figcaption>
          </figure>
        </div>
        <div v-if="!historical" class="asset-line">
          <span class="asset-meta">{{ assetKinds[selected.kind].review }}。更换图片会创建新版本，需重新核对。</span>
          <a-button v-if="!selected.reviewed" type="primary" :disabled="selected.viewCount !== 3" :loading="busy" @click="review">确认三视图一致</a-button>
        </div>
      </section>
      <section v-if="selected.kind !== 'face'" class="asset-section">
        <div class="asset-line">
          <h3>关联剧本</h3>
          <a-button type="primary" :disabled="!selected.reviewed || !bindingOptions.length || busy" @click="startBind()"><PlusOutlined aria-hidden="true" /> 关联剧本</a-button>
        </div>
        <p v-if="!selected.reviewed" class="asset-meta">核对三视图后即可在剧本中选用。</p>
        <p v-else-if="!bindingOptions.length" class="asset-meta">请先在剧本逆向工厂导入或读取一部可用的短剧。</p>
        <a-alert v-if="useError" type="warning" :message="useError"><template #action><a-button size="small" @click="readUsage()">重试</a-button></template></a-alert>
        <a-spin v-else :spinning="useLoading">
          <p v-if="!uses.length && !useLoading" class="asset-meta">暂无剧本引用</p>
          <div v-for="binding in uses" :key="binding.dramaId + ':' + assetBindingKey(binding)" class="asset-usage-row">
            <div><strong>{{ dramaName(binding.dramaId) ?? '已关联剧本' }}</strong><div class="asset-meta">{{ binding.roleName ?? binding.name }} · 使用 v{{ binding.asset.version }}</div></div>
            <a-space wrap>
              <a-button v-if="!historical && selected.reviewed && selected.version > binding.asset.version && dramaName(binding.dramaId)" size="small" @click="startBind(binding)">更新到 v{{ selected.version }}</a-button>
              <RouteButton size="small" :to="scriptLink(binding.dramaId)">打开剧本</RouteButton>
              <a-button size="small" type="text" danger @click="removeUsage(binding)">解除</a-button>
            </a-space>
          </div>
        </a-spin>
      </section>
    </div>
  </ADrawer>

  <a-modal v-model:open="editOpen" :title="editing ? '编辑资产设定' : '新建资产'" :ok-text="editing ? '保存' : '创建并添加素材'" cancel-text="取消"
    :confirm-loading="busy" :ok-button-props="{ disabled: !draft.name.trim() }" @ok="saveAsset">
    <a-form layout="vertical">
      <a-form-item label="资产类别"><a-select v-model:value="draft.kind" :options="types" :disabled="!!editing" /></a-form-item>
      <a-form-item label="资产名称" required><a-input v-model:value="draft.name" :maxlength="80" /></a-form-item>
      <div class="asset-description-header">
        <label for="asset-description">外观与设定</label>
        <a-button type="link" size="small" :loading="polishing" :disabled="busy || !(draft.name.trim() || draft.description.trim())" @click="preparePolish">
          <template #icon><StarOutlined aria-hidden="true" /></template>AI润色
        </a-button>
      </div>
      <a-form-item><a-textarea id="asset-description" v-model:value="draft.description" :placeholder="draft.kind === 'person' ? '例如：28 岁，及肩黑发，灰色羊毛大衣，右手戴银戒' : '填写外观、材质、颜色或空间布局'" :rows="4" :maxlength="2000" /></a-form-item>
    </a-form>
  </a-modal>

  <a-modal :open="polishOpen" title="AI润色外观与设定" :ok-text="polishQuote?.submitted ? '继续查看' : '确认润色'"
    :cancel-text="polishQuote?.submitted ? '稍后查看' : '取消'" :confirm-loading="polishing" :cancel-button-props="{ disabled: polishing }"
    :closable="!polishing" :keyboard="!polishing" :mask-closable="!polishing" @ok="submitPolish" @cancel="closePolish">
    <p v-if="isPreview">浏览器预览会回填示例文本。</p>
    <template v-else-if="polishQuote">
      <p v-if="polishQuote.submitted">正在等待本次润色结果。</p>
      <p v-else>将名称和外观设定发送给 AI 服务，润色结果会填回表单。</p>
      <p><strong>报价 ¥ {{ price(polishQuote.quote.amount) }}</strong></p>
    </template>
  </a-modal>

  <a-modal v-model:open="bindOpen" title="关联剧本" ok-text="确认关联" cancel-text="取消" :confirm-loading="busy"
    :ok-button-props="{ disabled: !bindTarget.dramaId || selected?.kind === 'person' && !bindTarget.roleName.trim() }" @ok="bind">
    <a-form layout="vertical">
      <a-form-item label="选择剧本"><a-select :value="bindTarget.dramaId || undefined" :options="bindingOptions" :disabled="!!selected?.projectId" placeholder="搜索或选择剧本" show-search option-filter-prop="label" @update:value="bindTarget.dramaId = $event as string" /></a-form-item>
      <a-form-item v-if="selected?.kind === 'person'" label="剧中角色名"><a-input v-model:value="bindTarget.roleName" :maxlength="80" :disabled="!!selected?.roleName" /></a-form-item>
      <p class="asset-meta">剧本将使用 v{{ selected?.version }}。更新资产后，可按剧本切换到新版本。</p>
    </a-form>
  </a-modal>

  <a-modal v-model:open="composeOpen" width="min(680px, calc(100vw - 32px))" title="合成剧内角色"
    ok-text="准备生成报价" cancel-text="取消"
    :ok-button-props="{ disabled: isPreview || !compose.faceId || !compose.costumeId || !compose.dramaId || !compose.roleName.trim() }" @ok="composeRole">
    <a-alert v-if="!faces.length || !costumes.length" type="info" show-icon message="先准备一张人脸参考和一套已核对三视图的服饰。" class="compose-note" />
    <a-alert v-else-if="!dramaOptions.length" type="info" show-icon message="请先在剧本逆向工厂读取原剧目录。" class="compose-note" />
    <a-form layout="vertical">
      <div class="compose-grid">
        <a-form-item label="人脸参考"><a-select v-model:value="compose.faceId" :options="faces.map(optionFor)" />
          <img v-if="chosenFace?.cover" class="compose-cover" :src="chosenFace.cover" alt="选中人脸参考" /></a-form-item>
        <a-form-item label="服饰"><a-select v-model:value="compose.costumeId" :options="costumes.map(optionFor)" />
          <img v-if="chosenCostume?.cover" class="compose-cover" :src="chosenCostume.cover" alt="选中服饰" /></a-form-item>
        <a-form-item label="指定短剧"><a-select v-model:value="compose.dramaId" :options="dramaOptions" /></a-form-item>
        <a-form-item label="剧中角色名"><a-input v-model:value="compose.roleName" :maxlength="80" /></a-form-item>
      </div>
      <p class="asset-meta">合成结果仅用于指定短剧。生成后核对三视图，再绑定到剧中角色。</p>
    </a-form>
  </a-modal>

  <a-modal :open="!!preparing" :title="'AI 生成' + generationLabel(requestMode)" ok-text="准备报价" cancel-text="取消" :confirm-loading="busy" @ok="prepareQuote" @cancel="preparing = undefined">
    <p>参考图片将上传到配置的 AI 服务。确认报价后提交生成任务。</p>
  </a-modal>

  <a-modal :open="!!quote" :title="'确认' + generationLabel(quote?.mode) + '生成报价'" ok-text="确认并生成" cancel-text="稍后处理"
    :confirm-loading="busy" @ok="submitQuote" @cancel="quote = undefined">
    <div v-if="quote" class="asset-detail">
      <p>{{ quote.name }} · {{ generationLabel(quote.mode) }}</p>
      <p><strong>报价 ¥ {{ price(quote.amount) }}</strong></p>
      <p class="asset-meta">有效期至 {{ new Date(quote.expiresAt).toLocaleString('zh-CN') }}</p>
      <div><a-button size="small" :disabled="busy" @click="cancelQuote(quote.id)">取消报价</a-button></div>
    </div>
  </a-modal>
</template>

<style scoped lang="scss">
.asset-toolbar, .asset-line { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); flex-wrap: wrap; }
.asset-description-header { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); margin-bottom: var(--sp-2); }
.asset-description-header :deep(.ant-btn) { padding-inline: 0; }
.asset-toolbar {
  position: sticky;
  top: calc(var(--sp-2) - var(--page-content-top-padding, 0px));
  z-index: 3;
  margin-bottom: var(--sp-4);
  border-radius: var(--radius-lg);
  transition: padding 180ms var(--motion-ease);
}
.asset-toolbar.is-floating { padding: var(--sp-2) var(--sp-3); }
.asset-toolbar.is-floating::before,
.asset-toolbar.is-floating::after { content: ''; position: absolute; pointer-events: none; }
.asset-toolbar.is-floating::before {
  z-index: -2;
  inset: -16px -16px -12px;
  backdrop-filter: blur(20px) saturate(150%);
  mask-image: linear-gradient(180deg, #000 0%, #000 calc(100% - 12px), transparent 100%),
    linear-gradient(90deg, transparent, #000 16px, #000 calc(100% - 16px), transparent);
  mask-composite: intersect;
}
.asset-toolbar.is-floating::after {
  z-index: -1;
  inset: 0;
  border-radius: inherit;
  background: color-mix(in srgb, var(--surface) 84%, transparent);
  box-shadow: 0 8px 24px rgb(0 0 0 / 12%);
}
:root[data-theme='glow'] .asset-toolbar.is-floating::before {
  background: linear-gradient(180deg, color-mix(in srgb, var(--paper) 82%, transparent) 0%, transparent 100%);
  backdrop-filter: var(--glass-blur-heavy);
}
:root[data-theme='glow'] .asset-toolbar.is-floating::after {
  background: var(--glass-floating-fill);
  box-shadow: var(--glass-floating-shadow);
}
:root[data-material='softglass'] .asset-toolbar.is-floating::before {
  background: transparent;
  backdrop-filter: var(--glass-blur);
  -webkit-backdrop-filter: var(--glass-blur);
}
:root[data-material='softglass'] .asset-toolbar.is-floating::after {
  background: color-mix(in srgb, rgb(var(--tint-r) var(--tint-g) var(--tint-b)) 42%, rgb(24 32 38 / 58%));
  backdrop-filter: var(--glass-blur-heavy);
  -webkit-backdrop-filter: var(--glass-blur-heavy);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 18%), inset 0 0 0 1px rgb(255 255 255 / 10%), 0 12px 32px rgb(0 0 0 / 32%), 0 2px 8px rgb(0 0 0 / 20%);
}
:root[data-material='softglass'][data-scheme='light'] .asset-toolbar.is-floating::after {
  background: color-mix(in srgb, rgb(var(--tint-r) var(--tint-g) var(--tint-b)) 22%, rgb(255 255 255 / 72%));
  box-shadow: var(--glass-floating-shadow);
}
:root[data-material='softglass'] .asset-card,
:root[data-material='softglass'] .asset-section {
  border-color: var(--line);
  background: rgb(255 255 255 / 4%);
  box-shadow: var(--glass-shadow);
}
:root[data-material='softglass'][data-scheme='light'] .asset-card,
:root[data-material='softglass'][data-scheme='light'] .asset-section {
  background: rgb(255 255 255 / 66%);
}
:root[data-theme='glow'] .asset-card,
:root[data-theme='glow'] .asset-section {
  border-color: transparent;
  background: rgb(255 255 255 / 72%);
  box-shadow: inset 0 1px 0 #fff, 0 4px 16px -4px rgb(26 48 82 / 7%);
}
.asset-search { width: min(100%, 240px); }
.asset-status-filter { min-width: 118px; }
.asset-context { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); }
.asset-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr)); gap: var(--sp-4); }
.asset-card { min-width: 0; overflow: hidden; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface); }
.asset-card-body { padding: var(--sp-3); display: grid; gap: var(--sp-2); }
.asset-card h3 { margin: 0; overflow-wrap: anywhere; }
.asset-card-preview { width: 100%; display: block; padding: 0; border: 0; cursor: pointer; background: var(--surface-alt); }
.asset-card-preview:focus-visible { outline: 2px solid var(--signal); outline-offset: -2px; }
.asset-cover { width: 100%; height: 174px; display: block; object-fit: contain; background: var(--surface-alt); }
.asset-placeholder { display: grid; place-items: center; font-size: 26px; color: var(--ink-500); }
.asset-meta { color: var(--ink-500); font-size: 13px; }
.asset-card-actions { margin-top: var(--sp-1); }
.asset-detail { display: grid; gap: var(--sp-3); }
.asset-detail p, .angle-grid figure { margin: 0; }
.asset-section { min-width: 0; display: grid; gap: var(--sp-3); padding: var(--sp-4); border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface); }
.asset-section h3 { margin: 0; }
.portrait-section { grid-template-columns: minmax(100px, 150px) minmax(0, 1fr); align-items: center; }
.portrait-image.angle-image { height: 172px; }
.asset-section-copy { display: grid; gap: var(--sp-2); }
.asset-placeholder-icon { color: var(--ink-500); font-size: 25px; }
.asset-usage-row { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-2); flex-wrap: wrap; padding: var(--sp-3) 0; }
.asset-usage-row + .asset-usage-row { border-top: 1px solid var(--line); }
.angle-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap: var(--sp-3); }
.angle-grid figure { min-width: 0; }
.angle-image { position: relative; min-height: 130px; height: 160px; display: grid; place-items: center; border: 1px solid var(--line); background: var(--surface-alt); border-radius: var(--radius-sm); overflow: hidden; }
.angle-image :deep(.ant-image) { position: absolute; inset: 0; }
.angle-image :deep(img) { display: block; width: 100%; height: 100%; object-fit: contain; }
.angle-grid figcaption { margin-top: var(--sp-2); }
.compose-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr)); gap: 0 var(--sp-4); }
.compose-cover { width: 100%; height: 102px; margin-top: var(--sp-2); object-fit: contain; background: var(--surface-alt); border-radius: var(--radius-sm); }
.compose-note { margin-bottom: var(--sp-3); }
@media (max-width: 520px) {
  .asset-section { padding: var(--sp-3); }
  .portrait-section { grid-template-columns: minmax(0, 1fr); }
}
</style>
