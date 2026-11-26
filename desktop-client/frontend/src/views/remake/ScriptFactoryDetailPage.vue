<script setup lang="ts">
import { ArrowLeftOutlined, ArrowRightOutlined, DownloadOutlined, FileTextOutlined, MinusOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons-vue'
import { App, Drawer as ADrawer } from 'ant-design-vue'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute } from 'vue-router'
import type { StoryboardProject } from '../../../../shared/materials'
import { storyboardOriginal, newPipelineProject, pipelineGenre, pipelineVideoPresets, workflowLabels,
  type PipelineProject, type StoryboardWorkflow, type WorkflowLimit, type WorkflowSummary } from '../../../../shared/storyboard-workflow'
import { sourceStyle, systemStyles, type StylePreset } from '../../../../shared/style-presets'
import { materialRequest } from '../../api/materials'
import { mediaRequest } from '../../api/media'
import { errorMessage } from '../../api/settings'
import { styleRequest } from '../../api/style-presets'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
import { formatMediaSize } from '../../stores/production'
import { ipcMode } from '../../utils/ipcRenderer.js'
import { useRemakeLibrary } from './useRemakeLibrary'
import ProjectAssetPanel from './ProjectAssetPanel.vue'

const { message, modal } = App.useApp()
const route = useRoute()
const dramaId = String(route.params.dramaId)
const demo = ipcMode === 'mock'
const { production, dramas, imports, reading, readError, load, accept } = useRemakeLibrary()
const drama = computed(() => dramas.value.find(({ id }) => id === dramaId))
const title = computed(() => drama.value?.outputTitle.trim() || drama.value?.name || '')
const episodes = computed(() => drama.value?.episodes.filter(({ bytes }) => !!bytes) ?? [])
const episodeOptions = computed(() => episodes.value.map(({ name }, index) => ({ value: name, label: '第 ' + (index + 1) + ' 集 · ' + name })))
const episodeLabel = (name: string) => episodeOptions.value.find(({ value }) => value === name)?.label ?? name
const imported = computed(() => imports.value.some(({ id }) => id === dramaId))
const selection = (episode: string) => ({ dramaId, outputId: storyboardOriginal, episode })
const project = ref(newPipelineProject(''))
const suggestedGenre = computed(() => pipelineGenre({ ...project.value, genre: '' }))
const currentGenre = computed(() => project.value.genre || suggestedGenre.value)
const draft = ref<PipelineProject>()
const stylePresets = ref<StylePreset[]>([])
const draftStyleKey = ref('')
const stylesLoading = ref(false)
const stylesError = ref('')
const runs = ref<WorkflowSummary[]>([])
const assetPanel = ref<InstanceType<typeof ProjectAssetPanel>>()
const outputPanel = ref<HTMLElement>()
const error = ref('')
const refreshing = ref(false)
const saving = ref(false)
const running = ref(false)
const adding = ref(false)
const sourceOpen = ref(false)
const infoOpen = ref(false)
const shareOpen = ref(false)
const logOpen = ref(false)
const header = ref<HTMLElement>()
const compactHeader = ref(false)
const exportOpen = ref(false)
const scriptOpen = ref(false)
const productOpen = ref(false)
const tab = ref(route.query.tab === 'assets' ? 'assets' : 'script')
const video = ref<{ title: string; url: string }>()
const image = ref<{ title: string; url: string }>()
const target = ref<WorkflowLimit>()
const selectedEpisodes = ref<string[]>([])
const budget = ref<number | undefined>(10)
const repeat = ref(false)
const projectStyle = computed(() => project.value.stylePreset ?? sourceStyle)
const styleKey = ({ id, version }: { id: string; version: number }) => `${id}:${version}`
const styleOptions = computed(() => {
  const active = projectStyle.value
  const groups = (['system', 'personal'] as const).map((source) => ({
    label: source === 'system' ? '系统预设' : '个人预设',
    options: stylePresets.value.filter((style) => style.source === source).map((style) => ({ label: `${style.name} · v${style.version}`, value: styleKey(style) })),
  })).filter(({ options }) => options.length)
  if (!stylePresets.value.some((style) => styleKey(style) === styleKey(active))) {
    groups.unshift({ label: '当前应用', options: [{ label: `${active.name} · v${active.version}`, value: styleKey(active) }] })
  }
  return groups
})
const stageStyles = computed(() => {
  if (!target.value || !['boards', 'artwork', 'stills', 'pipelineVideo'].includes(target.value)) return []
  return [...new Set(selectedEpisodes.value.map((episode) => {
    const run = runs.value.find((item) => item.episode === episode)
    const saved = run?.pipeline?.style
    const legacy = systemStyles.find(({ id }) => id === run?.style) ?? sourceStyle
    const style = target.value === 'boards' && (repeat.value && ready('boards', run) || !saved) ? projectStyle.value : saved ?? legacy
    return `${style.name} · v${style.version}`
  }))]
})
const exportEpisode = ref<string>()
const product = ref<StoryboardWorkflow>()
const productTab = ref<'shots' | 'assets' | 'final'>('shots')
const productPending = ref(false)
const scriptText = ref('')
const savedScript = ref('')
const scriptEpisode = ref<string>()
const scriptTitle = ref('')
let scriptProject: StoryboardProject | undefined
let scriptVersion = 0
let productVersion = 0
let runVersion = 0
let disposed = false
let timer: number | undefined
let videoSettingsWrite: Promise<unknown> | undefined

const working = (run?: WorkflowSummary) => run?.state === 'running' || run?.state === 'pausing'
const totals = computed(() => runs.value.reduce((sum, run) => ({
  original: sum.original + Number(!!run.scriptReady),
  adapted: sum.adapted + Number(!!run.pipeline?.adapted),
  boards: sum.boards + (run.pipeline?.boards ?? 0),
  assets: sum.assets + (run.pipeline?.assets ?? 0),
  artwork: sum.artwork + (run.pipeline?.artwork ?? 0),
  images: sum.images + (run.pipeline?.images ?? 0),
  videos: sum.videos + (run.pipeline?.videos ?? 0),
  previews: sum.previews + Number(!!run.pipeline?.preview),
  exports: sum.exports + (run.pipeline?.exports ?? 0),
}), { original: 0, adapted: 0, boards: 0, assets: 0, artwork: 0, images: 0, videos: 0, previews: 0, exports: 0 }))
const fullOriginal = computed(() => totals.value.original > 0 && totals.value.original === episodes.value.length)
const fullAdaptation = computed(() => totals.value.adapted > 0 && totals.value.adapted === episodes.value.length)
const videoPresets = Object.entries(pipelineVideoPresets).map(([value, label]) => ({ value, label: 'Seedance 2.0 · ' + label }))
const ratioOptions = ['9:16', '16:9', '1:1'].map((value) => ({ value, label: value }))
const stages: { key: WorkflowLimit; title: string; start: string; again: string }[] = [
  { key: 'script', title: '剧本反推', start: '反推剧本', again: '重新反推' },
  { key: 'adaptation', title: '改编剧本', start: '生成改编剧本', again: '重新生成改编剧本' },
  { key: 'boards', title: '分镜拆解', start: '拆解分镜', again: '重新拆解分镜' },
  { key: 'artwork', title: '人物 / 场景 / 道具', start: '生成资产', again: '重新生成资产' },
]
const labels = { script: '剧本反推', adaptation: '改编剧本', boards: '分镜拆解', artwork: '生成资产',
  stills: '生成分镜画面', pipelineVideo: '生成分镜视频', pipelineExport: '合成成片' }
const statusText = { running: '处理中', failed: '处理失败', done: '完成', pending: '待操作' }
const ready = (key: WorkflowLimit, run?: WorkflowSummary) => run?.stageStates?.[key] === 'done' || key === 'script' && !!run?.scriptReady
const complete = (key: WorkflowLimit) => episodes.value.length > 0 && episodes.value.every(({ name }) => ready(key, runs.value.find(({ episode }) => episode === name)))
function stageStatus(...keys: WorkflowLimit[]) {
  if (runs.value.some((run) => working(run) && run.through && keys.includes(run.through))) return 'running'
  if (runs.value.some((run) => run.state === 'failed' && run.through && keys.includes(run.through))) return 'failed'
  return keys.some(complete) ? 'done' : 'pending'
}
const stageNotes = computed(() => ({
  script: totals.value.original ? totals.value.original + '/' + episodes.value.length + ' 集原版反推完成' : '从原剧画面与字幕还原分集剧本',
  adaptation: totals.value.adapted ? totals.value.adapted + '/' + episodes.value.length + ' 集改编剧本已生成' : '根据原版剧本和改编要求生成',
  boards: totals.value.boards ? totals.value.boards + ' 个镜头已拆解' : '将改编剧本拆成可拍摄的镜头',
  artwork: totals.value.assets ? totals.value.artwork + '/' + totals.value.assets + ' 个素材已出图' : '生成剧内人物、场景和道具参考图',
}))
function eligible(stage: WorkflowLimit, run?: WorkflowSummary): boolean {
  if (working(run) || run?.state === 'failed' && run.through !== stage) return false
  if (stage === 'script') return true
  if (stage === 'adaptation') return !!run?.scriptReady
  if (stage === 'boards') return !!run?.pipeline?.adapted
  if (stage === 'artwork') return !!run?.pipeline?.assets
  if (stage === 'pipelineExport') return !!run?.pipeline?.videos && run.pipeline.videos === run.pipeline.boards
  return !!run?.pipeline?.boards
}
const targetOptions = computed(() => target.value ? episodeOptions.value.filter(({ value }) =>
  eligible(target.value!, runs.value.find(({ episode }) => episode === value))) : [])
const minBudget = computed(() => Math.max(.01, ...runs.value.filter(({ episode }) => selectedEpisodes.value.includes(episode))
  .map(({ budget }) => Math.ceil((budget ?? 0) / 10000) / 100)))
const canExport = computed(() => runs.value.some((run) => !working(run) && (run.pipeline?.preview || eligible('pipelineExport', run))))
const editable = computed(() => scriptText.value !== savedScript.value)
const readerCanSave = computed(() => scriptEpisode.value && scriptProject && editable.value && scriptText.value.trim() && scriptText.value.length <= 50000)

async function refreshRuns() {
  if (!drama.value?.available || disposed) return
  const version = ++runVersion
  refreshing.value = true
  try {
    const [records, latestProject] = await Promise.all([
      materialRequest('controller/materials/listWorkflows', { dramaId }),
      project.value.detectedGenre ? undefined : materialRequest('controller/materials/readPipelineProject', { dramaId }).catch(() => undefined),
    ])
    if (disposed || version !== runVersion) return
    const available = new Set(episodes.value.map(({ name }) => name))
    const order = new Map(episodeOptions.value.map(({ value }, index) => [value, index]))
    runs.value = records.filter(({ outputId, episode }) => outputId === storyboardOriginal && available.has(episode))
      .sort((a, b) => order.get(a.episode)! - order.get(b.episode)!)
    if (latestProject?.detectedGenre) project.value = { ...project.value, detectedGenre: latestProject.detectedGenre }
  } catch (cause) {
    if (!disposed && version === runVersion) error.value = errorMessage(cause)
  } finally {
    if (version === runVersion) refreshing.value = false
  }
}

async function showProjectAssets() {
  tab.value = 'assets'
  await nextTick()
  outputPanel.value?.scrollIntoView({ block: 'start' })
}

async function chooseRoleAsset(roleName: string) {
  productOpen.value = false
  await showProjectAssets()
  assetPanel.value?.openPicker(roleName)
}

async function refresh(reloadSource = false) {
  error.value = ''
  await load(reloadSource)
  if (!drama.value?.available || disposed) return
  try {
    project.value = await materialRequest('controller/materials/readPipelineProject', { dramaId })
  } catch (cause) {
    project.value = newPipelineProject(title.value)
    error.value = errorMessage(cause)
  }
  await refreshRuns()
}

async function openInfo() {
  draft.value = { ...project.value, video: { ...project.value.video } }
  draftStyleKey.value = styleKey(projectStyle.value)
  infoOpen.value = true
  stylesLoading.value = true
  stylesError.value = ''
  try { stylePresets.value = await styleRequest('controller/styles/list', undefined) }
  catch (cause) { stylesError.value = errorMessage(cause) }
  finally { stylesLoading.value = false }
}

async function saveInfo() {
  if (!draft.value || saving.value) return
  saving.value = true
  try {
    await videoSettingsWrite
    const chosen = stylePresets.value.find((style) => styleKey(style) === draftStyleKey.value)
    project.value = await materialRequest('controller/materials/savePipelineProject', { dramaId,
      project: { ...draft.value, video: project.value.video },
      styleSelection: chosen && styleKey(chosen) !== styleKey(projectStyle.value) ? { id: chosen.id, version: chosen.version } : undefined })
    infoOpen.value = false
  } catch (cause) {
    void message.error(errorMessage(cause))
  } finally {
    saving.value = false
  }
}

function updateVideo(settings: Partial<PipelineProject['video']>) {
  const next = { ...project.value, video: { ...project.value.video, ...settings } }
  project.value = next
  videoSettingsWrite = (videoSettingsWrite ?? Promise.resolve()).then(async () => {
    await materialRequest('controller/materials/savePipelineProject', { dramaId, project: next })
  }).catch((cause: unknown) => { error.value = errorMessage(cause) })
}

async function addEpisodes() {
  adding.value = true
  try {
    const updated = await mediaRequest('controller/media/addRemakeFiles', { dramaId })
    if (updated && !disposed) {
      if (imported.value) accept(updated)
      else await production.readLibrary()
    }
  } catch (cause) {
    void message.error(errorMessage(cause))
  } finally {
    adding.value = false
  }
}

async function previewSource(episode: string) {
  try {
    const url = await mediaRequest('controller/media/previewEpisode', selection(episode))
    if (!disposed) video.value = { title: episodeLabel(episode), url }
  } catch (cause) {
    void message.error(errorMessage(cause))
  }
}

function openStage(stage: WorkflowLimit) {
  target.value = stage
  const options = targetOptions.value.map(({ value }) => value)
  const preferred = typeof route.query.episode === 'string' && options.includes(route.query.episode) ? route.query.episode : undefined
  const pending = options.filter((episode) => !ready(stage, runs.value.find((run) => run.episode === episode)))
  selectedEpisodes.value = preferred ? [preferred] : pending.length ? pending : options
  repeat.value = options.length > 0 && !pending.length && stage !== 'pipelineExport'
  budget.value = Math.max(10, minBudget.value)
}
const closesTarget = (open: boolean) => { if (!open && !running.value) target.value = undefined }

async function runStage() {
  if (!target.value || running.value || !budget.value || budget.value < minBudget.value || !selectedEpisodes.value.length) return
  const through = target.value
  const micros = Math.round(budget.value * 1_000_000)
  running.value = true
  error.value = ''
  const failures: string[] = []
  try {
    await videoSettingsWrite
    for (const episode of selectedEpisodes.value) {
      if (disposed) break
      const existing = runs.value.find((run) => run.episode === episode)
      if (!eligible(through, existing)) continue
      try {
        await materialRequest('controller/materials/startWorkflow', { ...selection(episode), style: existing?.style ?? 'source', budget: micros,
          through, restart: repeat.value })
      } catch (cause) {
        failures.push(episode + ' · ' + errorMessage(cause))
      }
    }
    if (!disposed) {
      target.value = undefined
      if (through === 'pipelineExport') tab.value = 'final'
      if (failures.length) error.value = failures.join('；')
      await refreshRuns()
    }
  } finally {
    running.value = false
  }
}

async function control(run: WorkflowSummary, action: 'pause' | 'resume' | 'retry') {
  if (running.value) return
  running.value = true
  try {
    await materialRequest('controller/materials/controlWorkflow', { ...selection(run.episode), through: run.through, action })
    await refreshRuns()
  } catch (cause) {
    void message.error(errorMessage(cause))
  } finally {
    running.value = false
  }
}

async function readScript(kind: 'original' | 'adapted', record?: WorkflowSummary) {
  const current = ++scriptVersion
  try {
    const items = record ? [record] : runs.value.filter((run) => kind === 'adapted' ? run.pipeline?.adapted : run.scriptReady)
    const [data, saved] = await Promise.all([
      Promise.all(items.map(({ episode }) => materialRequest('controller/materials/readWorkflow', selection(episode)))),
      kind === 'original' ? materialRequest('controller/materials/getStoryboardProject', { dramaId }) : undefined,
    ])
    if (current !== scriptVersion || disposed) return
    const content = data.flatMap((run) => {
      if (!run) return []
      const key = JSON.stringify([storyboardOriginal, run.episode])
      const value = kind === 'adapted' ? run.pipeline?.adaptation : saved?.scripts?.[key] ?? run.script
      return value ? [record ? value : episodeLabel(run.episode) + '\n\n' + value] : []
    }).join('\n\n')
    if (!content) throw new Error('剧本尚未生成')
    scriptTitle.value = record ? episodeLabel(record.episode) + (kind === 'adapted' ? ' · 改编剧本' : ' · 原版反推')
      : kind === 'adapted' ? (project.value.title || title.value) + ' · 改编剧本' : '全剧剧本反推'
    scriptEpisode.value = kind === 'original' ? record?.episode : undefined
    scriptProject = saved
    scriptText.value = savedScript.value = content
    scriptOpen.value = true
  } catch (cause) {
    if (current === scriptVersion && !disposed) void message.error(errorMessage(cause))
  }
}

async function saveScript() {
  if (!scriptEpisode.value || !scriptProject || !readerCanSave.value || saving.value) return
  const key = JSON.stringify([storyboardOriginal, scriptEpisode.value])
  saving.value = true
  try {
    const latest = await materialRequest('controller/materials/getStoryboardProject', { dramaId })
    if (latest.scripts?.[key] !== scriptProject.scripts?.[key]) throw new Error('该集剧本已被其他窗口更新，请重新阅读后再保存')
    const copy = scriptText.value
    scriptProject = await materialRequest('controller/materials/saveStoryboardProject', { dramaId,
      project: { ...latest, scripts: { ...latest.scripts, [key]: copy } } })
    savedScript.value = copy
    void message.success('剧本已保存')
  } catch (cause) {
    void message.error(errorMessage(cause))
  } finally {
    saving.value = false
  }
}

function confirmScriptClose() {
  if (!scriptOpen.value || !editable.value) return true
  return new Promise<boolean>((resolve) => modal.confirm({
    title: '剧本有未保存的修改', okText: '放弃修改', cancelText: '继续编辑', onOk: () => resolve(true), onCancel: () => resolve(false),
  }))
}
async function closeScript() { if (await confirmScriptClose()) scriptOpen.value = false }
onBeforeRouteLeave(confirmScriptClose)

function download(name: string, content: string, mime = 'text/plain') {
  const url = URL.createObjectURL(new Blob([content], { type: mime + ';charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name.replace(/[<>:"/\\|?*]/g, '_')
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function shareProject() {
  if (saving.value) return
  saving.value = true
  try {
    const [records, saved] = await Promise.all([
      Promise.all(runs.value.map(({ episode }) => materialRequest('controller/materials/readWorkflow', selection(episode)))),
      materialRequest('controller/materials/getStoryboardProject', { dramaId }),
    ])
    const { title: projectTitle, ratio, adaptationNotes } = project.value
    const contents = { title: projectTitle, genre: currentGenre.value, ratio, adaptationNotes, episodes: records.flatMap((run) => run ? [{
      name: run.episode, original: saved.scripts?.[JSON.stringify([storyboardOriginal, run.episode])] ?? run.script,
      adaptation: run.pipeline?.adaptation, boards: run.pipeline?.boards.map(({ description, prompt, dialogue, assets }) => ({ description, prompt, dialogue, assets })),
      assets: run.pipeline?.assets.map(({ kind, name, description }) => ({ kind, name, description })),
    }] : []) }
    download(projectTitle + '-项目资料.json', JSON.stringify(contents, null, 2), 'application/json')
    shareOpen.value = false
  } catch (cause) {
    void message.error(errorMessage(cause))
  } finally {
    saving.value = false
  }
}

async function readProduct(key: typeof productTab.value, episode: string) {
  const current = ++productVersion
  productTab.value = key
  product.value = undefined
  productPending.value = true
  productOpen.value = true
  try {
    const item = await materialRequest('controller/materials/readWorkflow', selection(episode))
    if (current === productVersion && !disposed) product.value = item ?? undefined
  } catch (cause) {
    if (current === productVersion && !disposed) void message.error(errorMessage(cause))
  } finally {
    if (current === productVersion) productPending.value = false
  }
}

const exportOptions = computed(() => episodeOptions.value.filter(({ value }) => {
  const run = runs.value.find(({ episode }) => episode === value)
  return !working(run) && (run?.pipeline?.preview || eligible('pipelineExport', run))
}))
function openExport() {
  exportEpisode.value = exportOptions.value[0]?.value
  exportOpen.value = true
}

async function exportFinal(episode: string) {
  if (saving.value) return
  const run = runs.value.find((item) => item.episode === episode)
  if (!run?.pipeline?.preview) {
    exportOpen.value = false
    openStage('pipelineExport')
    selectedEpisodes.value = [episode]
    return
  }
  saving.value = true
  try {
    const count = await materialRequest('controller/materials/exportPipelineVideo', selection(episode))
    if (count !== null) {
      exportOpen.value = false
      void message.success('成片已保存')
      await refreshRuns()
    }
  } catch (cause) {
    void message.error(errorMessage(cause))
  } finally {
    saving.value = false
  }
}

watch(header, (element, _, onCleanup) => {
  const scrollArea = element?.closest('.page-content')
  if (!scrollArea) return
  const updateHeader = () => { compactHeader.value = scrollArea.scrollTop > 24 }
  updateHeader()
  scrollArea.addEventListener('scroll', updateHeader, { passive: true })
  onCleanup(() => scrollArea.removeEventListener('scroll', updateHeader))
})

onMounted(async () => {
  await refresh()
  if (disposed) return
  if (route.query.tab === 'assets') await showProjectAssets()
  timer = window.setInterval(() => {
    if (runs.value.some(working) && !running.value && !refreshing.value) void refreshRuns()
  }, 2200)
})
onUnmounted(() => { disposed = true; window.clearInterval(timer) })
</script>

<template>
  <div class="pipeline-page">
    <a-alert v-if="error || readError || production.error" type="warning" show-icon closable :message="error || readError || production.error" @close="error = ''" />
    <a-spin v-if="reading && !drama" class="pipeline-loading" />
    <a-empty v-else-if="!drama?.available" class="workbench-panel" description="找不到这个剧目，请回到剧目列表重新扫描">
      <RouteButton :to="{ name: RouteName.scriptFactory }">返回剧目列表</RouteButton>
    </a-empty>
    <template v-else>
      <header ref="header" class="pipeline-header" :class="{ 'pipeline-header--compact': compactHeader }">
        <RouteButton class="pipeline-back" aria-label="返回剧目列表" :to="{ name: RouteName.scriptFactory }"><ArrowLeftOutlined /></RouteButton>
        <div class="pipeline-heading">
          <div v-if="!compactHeader" class="pipeline-kicker"><span>STUDIO PIPELINE</span>
            <button class="pipeline-genre" type="button" title="修改题材" @click="openInfo">题材 · {{ currentGenre || '待识别' }}</button>
            <a-tag>{{ project.ratio }}</a-tag><a-tag v-if="demo" color="gold">演示模式</a-tag>
          </div>
          <h1>{{ project.title || title }}</h1>
        </div>
        <a-space class="pipeline-actions" wrap>
          <a-button type="text" @click="openInfo">项目信息</a-button>
          <a-button type="text" @click="showProjectAssets">剧本素材</a-button>
          <a-button type="text" @click="logOpen = true"><FileTextOutlined /> 处理记录</a-button>
          <a-button type="text" @click="shareOpen = true">分享</a-button>
          <a-button :loading="refreshing || reading" @click="refresh(true)"><ReloadOutlined /> 刷新</a-button>
          <a-button type="primary" :disabled="!canExport" @click="openExport">导出成片</a-button>
        </a-space>
      </header>

      <div class="pipeline-grid" aria-label="生产流水线">
        <article class="pipeline-card">
          <div class="pipeline-card-meta"><span>01</span><b :data-status="episodes.length ? 'done' : 'pending'">{{ episodes.length ? '完成' : '待操作' }}</b></div>
          <h2>剧集上传</h2>
          <p>{{ episodes.length ? episodes.length + ' 集已就绪' : '请添加原片分集' }}</p>
          <div class="pipeline-card-actions"><a-button size="small" @click="sourceOpen = true">上传剧集</a-button></div>
        </article>
        <article v-for="(stage, index) in stages" :key="stage.key" class="pipeline-card">
          <div class="pipeline-card-meta"><span>0{{ index + 2 }}</span><b :data-status="stageStatus(stage.key)">{{ statusText[stageStatus(stage.key)] }}</b></div>
          <h2>{{ stage.title }}</h2>
          <p>{{ stageNotes[stage.key as keyof typeof stageNotes] }}</p>
          <div class="pipeline-card-actions">
            <a-button size="small" type="primary" :disabled="!episodes.some(({ name }) => eligible(stage.key, runs.find(({ episode }) => episode === name))) || running"
              @click="openStage(stage.key)">{{ complete(stage.key) ? stage.again : stage.start }}</a-button>
          </div>
        </article>
        <article class="pipeline-card pipeline-render">
          <div class="pipeline-card-meta"><span>06</span><b :data-status="stageStatus('stills', 'pipelineVideo')">{{ statusText[stageStatus('stills', 'pipelineVideo')] }}</b></div>
          <h2>分镜画面 + 视频</h2>
          <p>{{ totals.images }}/{{ totals.boards }} 画面 · {{ totals.videos }}/{{ totals.boards }} 视频</p>
          <a-button class="pipeline-style-button" type="link" size="small" @click="openInfo">剧目风格 · {{ projectStyle.name }} · v{{ projectStyle.version }}</a-button>
          <div class="pipeline-render-options">
            <a-select :value="project.video.preset" size="small" :options="videoPresets" aria-label="分镜生成方案"
              @change="(value) => updateVideo({ preset: value as PipelineProject['video']['preset'] })" />
            <div class="pipeline-inline">
              <a-space-compact class="pipeline-duration">
                <a-button aria-label="减少视频时长" size="small" :disabled="project.video.duration <= 2" @click="updateVideo({ duration: project.video.duration - 1 })"><MinusOutlined /></a-button>
                <a-input-number :value="project.video.duration" :min="2" :max="12" :precision="0" :controls="false" size="small" aria-label="每镜视频时长（秒）"
                  @change="(value) => { if (typeof value === 'number' && value >= 2 && value <= 12) updateVideo({ duration: value }) }" />
                <a-button aria-label="增加视频时长" size="small" :disabled="project.video.duration >= 12" @click="updateVideo({ duration: project.video.duration + 1 })"><PlusOutlined /></a-button>
              </a-space-compact>
              <a-checkbox :checked="project.video.dialogue" @change="updateVideo({ dialogue: $event.target.checked })">台词</a-checkbox>
              <a-checkbox :checked="project.video.continuity" @change="updateVideo({ continuity: $event.target.checked })">连贯</a-checkbox>
            </div>
          </div>
          <div class="pipeline-card-actions">
            <a-button size="small" :disabled="!runs.some((run) => eligible('stills', run)) || running" @click="openStage('stills')">画面 {{ totals.images }}/{{ totals.boards }}</a-button>
            <a-button size="small" type="primary" :disabled="!runs.some((run) => eligible('pipelineVideo', run)) || running" @click="openStage('pipelineVideo')">视频 {{ totals.videos }}/{{ totals.boards }}</a-button>
          </div>
        </article>
        <article class="pipeline-card">
          <div class="pipeline-card-meta"><span>07</span><b :data-status="stageStatus('pipelineExport')">{{ statusText[stageStatus('pipelineExport')] }}</b></div>
          <h2>成片导出</h2>
          <p>FFmpeg 合成分镜、音轨与字幕</p>
          <div class="pipeline-card-actions"><a-button size="small" :disabled="!canExport" @click="openExport">导出成片</a-button></div>
        </article>
      </div>

      <section ref="outputPanel" class="pipeline-output workbench-panel" aria-labelledby="pipeline-output-title">
        <header>
          <div><div class="pipeline-kicker">OUTPUT</div><h2 id="pipeline-output-title">生产产物</h2></div>
          <div class="pipeline-totals"><a-tag>{{ totals.original + totals.adapted + Number(fullOriginal) + Number(fullAdaptation) }} 份剧本</a-tag><a-tag>{{ totals.boards }} 镜</a-tag><a-tag>{{ totals.videos }} 条视频</a-tag><a-tag>{{ totals.exports }} 次导出</a-tag></div>
        </header>
        <a-tabs v-model:active-key="tab" size="small">
          <a-tab-pane key="script" tab="剧本">
            <a-empty v-if="!totals.original && !totals.adapted" description="剧本反推完成后可在这里阅读" />
            <div v-if="fullAdaptation" class="pipeline-row">
              <a-tag color="gold">改编剧本</a-tag><div><strong>{{ project.title || title }} · 改编剧本</strong><small>{{ totals.adapted }} 集</small></div>
              <a-button type="link" size="small" @click="readScript('adapted')">阅读 <ArrowRightOutlined /></a-button>
            </div>
            <div v-if="fullOriginal" class="pipeline-row">
              <a-tag>原版反推</a-tag><div><strong>全剧剧本反推</strong><small>{{ totals.original }} 集</small></div>
              <a-button type="link" size="small" @click="readScript('original')">阅读 <ArrowRightOutlined /></a-button>
            </div>
            <template v-for="run in runs" :key="run.episode">
              <div v-if="run.pipeline?.adapted" class="pipeline-row">
                <a-tag color="gold">改编剧本</a-tag><div><strong>{{ episodeLabel(run.episode) }} · 改编剧本</strong><small>{{ run.pipeline.scriptLength ?? 0 }} 字 · {{ new Date(run.updatedAt).toLocaleString('zh-CN') }}</small></div>
                <a-button type="link" size="small" @click="readScript('adapted', run)">阅读 <ArrowRightOutlined /></a-button>
              </div>
              <div v-if="run.scriptReady" class="pipeline-row">
                <a-tag>原版反推</a-tag><div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.scriptLength ?? 0 }} 字 · {{ run.shotCount }} 个原片镜头</small></div>
                <a-button type="link" size="small" @click="readScript('original', run)">阅读 <ArrowRightOutlined /></a-button>
              </div>
            </template>
          </a-tab-pane>
          <a-tab-pane key="shots" tab="分镜">
            <a-empty v-if="!totals.boards" description="拆解完成后可查看分镜和视频" />
            <div v-for="run in runs.filter((item) => item.pipeline?.boards)" :key="run.episode" class="pipeline-row">
              <a-tag>改编分镜</a-tag><div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.pipeline?.boards }} 镜 · {{ run.pipeline?.videos }} 条视频</small></div>
              <a-button type="link" size="small" @click="readProduct('shots', run.episode)">查看 <ArrowRightOutlined /></a-button>
            </div>
          </a-tab-pane>
          <a-tab-pane key="assets" tab="素材">
            <ProjectAssetPanel v-if="tab === 'assets'" ref="assetPanel" :drama-id="dramaId" />
            <a-empty v-if="!totals.assets" description="分镜拆解后可在这里查看本剧提取的人物、场景和道具" />
            <div v-for="run in runs.filter((item) => item.pipeline?.assets)" :key="run.episode" class="pipeline-row">
              <a-tag>剧内素材</a-tag><div><strong>{{ episodeLabel(run.episode) }}</strong><small>{{ run.pipeline?.artwork }}/{{ run.pipeline?.assets }} 已出图</small></div>
              <a-button type="link" size="small" @click="readProduct('assets', run.episode)">查看 <ArrowRightOutlined /></a-button>
            </div>
          </a-tab-pane>
          <a-tab-pane key="final" tab="成片">
            <a-empty v-if="!totals.previews" description="合成完成后可预览和保存 MP4" />
            <div v-for="run in runs.filter((item) => item.pipeline?.preview)" :key="run.episode" class="pipeline-row">
              <a-tag>成片</a-tag><div><strong>{{ episodeLabel(run.episode) }}</strong><small>已导出 {{ run.pipeline?.exports }} 次</small></div>
              <a-space wrap><a-button type="link" size="small" @click="readProduct('final', run.episode)">预览</a-button>
                <a-button type="link" size="small" :loading="saving" :disabled="demo" @click="exportFinal(run.episode)">保存 MP4</a-button></a-space>
            </div>
          </a-tab-pane>
        </a-tabs>
      </section>
    </template>
  </div>

  <a-modal v-model:open="sourceOpen" title="上传剧集" width="720px" :footer="null">
    <div class="dialog-toolbar">
      <span class="pipeline-muted">{{ imported ? '添加到本机导入项目' : '添加到工作目录的原剧文件夹' }}</span>
      <a-space wrap>
        <a-button :loading="reading" @click="refresh(true)">重新扫描</a-button>
        <a-button type="primary" :loading="adding" :disabled="demo" @click="addEpisodes">添加剧集</a-button>
      </a-space>
    </div>
    <a-list size="small" :data-source="episodes">
      <template #renderItem="{ item }">
        <a-list-item>
          <a-list-item-meta :title="episodeLabel(item.name)" :description="formatMediaSize(item.bytes || 0)" />
          <template #actions>
            <a-button type="link" size="small" :disabled="demo" @click="previewSource(item.name)">预览原片</a-button>
          </template>
        </a-list-item>
      </template>
    </a-list>
  </a-modal>

  <a-modal v-model:open="infoOpen" title="项目信息" ok-text="保存" cancel-text="取消" :confirm-loading="saving"
    :ok-button-props="{ disabled: !draft?.title.trim() }" @ok="saveInfo">
    <a-form v-if="draft" layout="vertical">
      <a-form-item label="项目名称" required><a-input v-model:value="draft.title" aria-label="项目名称" :maxlength="120" /></a-form-item>
      <a-form-item label="题材" extra="留空时使用自动识别的题材">
        <a-input v-model:value="draft.genre" aria-label="题材" :maxlength="30" :placeholder="suggestedGenre || '等待自动识别'" allow-clear />
      </a-form-item>
      <a-form-item label="画幅"><a-select v-model:value="draft.ratio" :options="ratioOptions" aria-label="画幅" /></a-form-item>
      <a-form-item label="剧目风格" html-for="pipeline-style" extra="新拆解的分集使用所选版本。已拆解的分集重新拆解后应用。">
        <a-select id="pipeline-style" v-model:value="draftStyleKey" :options="styleOptions" :loading="stylesLoading" />
        <a-alert v-if="stylesError" type="warning" show-icon :message="stylesError" />
        <RouteButton type="link" class="pipeline-style-button" :to="{ name: RouteName.stylePresets }">管理风格预设</RouteButton>
      </a-form-item>
      <a-form-item label="改编要求"><a-textarea v-model:value="draft.adaptationNotes" :rows="4" aria-label="改编要求" :maxlength="2500" /></a-form-item>
    </a-form>
  </a-modal>

  <a-modal v-model:open="shareOpen" title="分享项目" ok-text="下载项目资料" cancel-text="取消" :confirm-loading="saving" @ok="shareProject">
    <p>下载项目资料 JSON，包含剧本、分镜、资产描述和项目信息。视频可在「成片」中另存。</p>
  </a-modal>

  <a-modal :open="!!target" :title="target ? labels[target] : ''" ok-text="开始处理" cancel-text="取消"
    :confirm-loading="running" :closable="!running" :mask-closable="!running" :keyboard="!running"
    :cancel-button-props="{ disabled: running }"
    :ok-button-props="{ disabled: !selectedEpisodes.length || !budget || budget < minBudget || budget > 10000 }"
    @update:open="closesTarget" @ok="runStage">
    <a-form layout="vertical">
      <a-form-item label="处理分集"><a-select v-model:value="selectedEpisodes" aria-label="处理分集" mode="multiple" :max-tag-count="4" :options="targetOptions" /></a-form-item>
      <a-form-item v-if="target !== 'pipelineExport'" label="每集累计报价预算（元）">
        <a-input-number v-model:value="budget" aria-label="每集累计报价预算（元）" :min="minBudget" :max="10000" :precision="2" />
      </a-form-item>
      <a-checkbox v-if="target && target !== 'pipelineExport'" v-model:checked="repeat">重新处理已完成分集</a-checkbox>
    </a-form>
    <a-alert v-if="repeat && ['script', 'adaptation', 'boards', 'pipelineVideo'].includes(target ?? '')" class="dialog-alert" type="warning" show-icon
      message="重新处理会更新当前结果，依赖这些结果的下游阶段需要重新生成。" />
    <p v-if="stageStyles.length" class="pipeline-muted">本次使用风格 · {{ stageStyles.join('、') }}</p>
  </a-modal>

  <a-modal v-model:open="exportOpen" title="导出成片" :ok-text="runs.find(({ episode }) => episode === exportEpisode)?.pipeline?.preview ? '保存 MP4' : '合成成片'"
    cancel-text="取消" :confirm-loading="saving" :ok-button-props="{ disabled: !exportEpisode || demo && !!runs.find(({ episode }) => episode === exportEpisode)?.pipeline?.preview }"
    @ok="exportEpisode && exportFinal(exportEpisode)">
    <a-select v-model:value="exportEpisode" class="dialog-select" :options="exportOptions" aria-label="导出分集" placeholder="选择分集" />
  </a-modal>

  <a-modal :open="scriptOpen" :title="scriptTitle" width="820px" :mask-closable="false" @cancel="closeScript">
    <a-textarea v-if="scriptEpisode" v-model:value="scriptText" :auto-size="{ minRows: 12, maxRows: 22 }" aria-label="分集剧本" />
    <pre v-else class="pipeline-script">{{ scriptText }}</pre>
    <p v-if="scriptEpisode && scriptText.length > 50000" class="pipeline-muted">编辑后的剧本须控制在 50,000 字以内才能保存。</p>
    <template #footer>
      <a-button @click="download(title + '-' + scriptTitle + '.txt', scriptText)"><DownloadOutlined /> 导出 TXT</a-button>
      <a-button v-if="scriptEpisode" type="primary" :disabled="!readerCanSave" :loading="saving" @click="saveScript">保存剧本</a-button>
      <a-button @click="closeScript">关闭</a-button>
    </template>
  </a-modal>

  <a-modal v-model:open="productOpen" :title="(product ? episodeLabel(product.episode) + ' · ' : '') + ({ shots: '分镜', assets: '素材', final: '成片' }[productTab])"
    width="880px" :footer="null">
    <a-spin :spinning="productPending">
      <p v-if="product?.pipeline?.stylePreset && productTab !== 'final'" class="pipeline-muted">
        分集风格 · {{ product.pipeline.stylePreset.name }} · v{{ product.pipeline.stylePreset.version }}
      </p>
      <div v-if="productTab === 'shots'" class="pipeline-gallery">
        <article v-for="(board, index) in product?.pipeline?.boards" :key="board.id">
          <button v-if="board.image" class="pipeline-thumb" type="button" @click="image = { title: '分镜 ' + (index + 1), url: board.image }">
            <img :src="board.image" :alt="'分镜 ' + (index + 1)" />
          </button>
          <strong>镜头 {{ index + 1 }}</strong><p>{{ board.description }}</p>
          <small v-if="board.dialogue">对白 · {{ board.dialogue }}</small>
          <details v-if="board.videoPrompt" class="pipeline-prompt">
            <summary>视频生成提示词</summary>
            <pre>{{ board.videoPrompt }}</pre>
          </details>
          <a-button v-if="board.video" size="small" @click="video = { title: '分镜 ' + (index + 1), url: board.video }">播放视频</a-button>
        </article>
      </div>
      <div v-else-if="productTab === 'assets'" class="pipeline-gallery">
        <article v-for="asset in product?.pipeline?.assets" :key="asset.id">
          <button v-if="asset.image" class="pipeline-thumb" type="button" @click="image = { title: asset.name, url: asset.image }">
            <img :src="asset.image" :alt="asset.name" />
          </button>
          <strong>{{ asset.kind }} · {{ asset.name }}</strong><p>{{ asset.description }}</p>
          <a-button v-if="asset.kind === '人物'" size="small" @click="chooseRoleAsset(asset.name)">为此角色选用资产</a-button>
        </article>
      </div>
      <video v-else-if="product?.pipeline?.preview" controls playsinline :src="product.pipeline.preview" class="pipeline-player" />
      <a-empty v-else-if="!productPending" description="暂无产物" />
    </a-spin>
  </a-modal>

  <a-modal :open="!!video" :title="video?.title" width="780px" :footer="null" @cancel="video = undefined">
    <video v-if="video" controls playsinline :src="video.url" class="pipeline-player" />
  </a-modal>
  <a-modal :open="!!image" :title="image?.title" width="780px" :footer="null" @cancel="image = undefined">
    <img v-if="image" :src="image.url" :alt="image.title" class="pipeline-player" />
  </a-modal>

  <a-drawer v-model:open="logOpen" title="处理记录" width="min(540px, 100%)">
    <a-empty v-if="!runs.length" description="还没有处理记录" />
    <div v-for="run in runs" :key="run.episode" class="pipeline-log-row">
      <strong>{{ episodeLabel(run.episode) }}</strong>
      <p>{{ run.stage || (run.through && labels[run.through]) || '逆向流水线' }} · {{ run.state === 'paused' && run.scriptReady && run.through === 'script' ? '已完成' : workflowLabels[run.state] }}</p>
      <small>{{ new Date(run.updatedAt).toLocaleString('zh-CN') }}</small>
      <a-alert v-if="run.error" type="error" show-icon :message="run.error" />
      <a-space v-if="run.through" wrap>
        <a-button v-if="working(run)" size="small" :disabled="run.state === 'pausing' || running" @click="control(run, 'pause')">暂停</a-button>
        <a-button v-if="run.state === 'paused' && !(run.scriptReady && run.through === 'script')" size="small" :disabled="running" @click="control(run, 'resume')">继续</a-button>
        <a-button v-if="run.state === 'failed'" size="small" :disabled="running" @click="control(run, 'retry')">重试当前步骤</a-button>
      </a-space>
    </div>
  </a-drawer>
</template>

<style scoped>
.pipeline-page { display: grid; gap: var(--sp-4); min-width: 0; container-type: inline-size; }
.pipeline-loading { padding: var(--sp-6); }
.pipeline-header {
  --header-height: 68px;
  --compact-height: 52px;
  position: sticky;
  top: calc(-1 * var(--page-content-top-padding, 0px));
  z-index: 3;
  display: grid;
  grid-template: 'back heading actions' / auto minmax(0, 1fr) auto;
  align-items: end;
  gap: var(--sp-3);
  min-height: var(--header-height);
  margin-block: var(--sp-2) var(--sp-1);
}
.pipeline-header--compact {
  top: calc(var(--sp-2) - var(--page-content-top-padding, 0px));
  align-items: center;
  min-height: var(--compact-height);
  margin-block-end: calc(var(--sp-1) + var(--header-height) - var(--compact-height));
  padding: 0 var(--sp-3);
  border-radius: var(--radius-lg);
}
.pipeline-header--compact::before,
.pipeline-header--compact::after {
  position: absolute;
  pointer-events: none;
  content: '';
}
.pipeline-header--compact::before {
  z-index: -2;
  inset: calc(-1 * var(--sp-2)) calc(-1 * var(--sp-3));
  backdrop-filter: blur(20px) saturate(135%);
  mask-image: linear-gradient(#000 calc(100% - var(--sp-2)), transparent),
    linear-gradient(90deg, transparent, #000 var(--sp-3), #000 calc(100% - var(--sp-3)), transparent);
  mask-composite: intersect;
}
.pipeline-header--compact::after {
  z-index: -1;
  inset: 0;
  border-radius: inherit;
  background: linear-gradient(110deg,
    color-mix(in srgb, var(--surface) 72%, transparent),
    color-mix(in srgb, var(--surface-alt) 58%, transparent));
  box-shadow: 0 6px 24px color-mix(in srgb, var(--ink-900) 9%, transparent);
}
.pipeline-header.pipeline-header--compact :deep(.ant-btn) {
  border-radius: var(--radius-md);
  transition-property: background-color, border-color, box-shadow, color;
}
.pipeline-header.pipeline-header--compact :deep(.ant-btn-default),
.pipeline-header.pipeline-header--compact :deep(.ant-btn-primary:disabled) {
  border-color: transparent;
  background: color-mix(in srgb, var(--surface-alt) 75%, transparent);
  box-shadow: none;
}
.pipeline-header--compact :deep(.ant-btn-default:not(:disabled):hover) { background: var(--surface-alt); }
.pipeline-back { grid-area: back; margin-block-end: 2px; padding-inline: 9px; }
.pipeline-header--compact .pipeline-back { margin-block-end: 0; }
.pipeline-heading { grid-area: heading; min-width: 0; }
.pipeline-kicker { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; color: var(--ink-500); font: 600 10px/1.5 monospace; letter-spacing: .14em; }
.pipeline-kicker :deep(.ant-tag) { margin: 0; font: 11px/18px var(--font-sans, sans-serif); letter-spacing: normal; }
.pipeline-genre { padding: 0 6px; border: 1px solid var(--line); border-radius: 4px; color: var(--ink-900); background: var(--surface-alt); cursor: pointer; font: 11px/18px var(--font-sans, sans-serif); letter-spacing: normal; }
.pipeline-genre:hover, .pipeline-genre:focus-visible { border-color: var(--signal); }
.pipeline-heading h1 { margin: 3px 0 0; font-size: clamp(23px, 3vw, 32px); line-height: 1.2; overflow-wrap: anywhere; }
.pipeline-header--compact h1 { margin: 0; overflow: hidden; font-size: 19px; text-overflow: ellipsis; white-space: nowrap; }
.pipeline-actions { grid-area: actions; justify-self: end; }
.pipeline-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.pipeline-card { display: flex; flex-direction: column; min-width: 0; min-height: 150px; padding: 13px 15px 14px; border: 1px solid var(--line); border-radius: var(--radius-lg); background: var(--surface); box-shadow: var(--card-shadow); }
.pipeline-card-meta { display: flex; justify-content: space-between; align-items: center; color: var(--ink-500); font: 10px/1.4 monospace; }
.pipeline-card-meta b { padding: 2px 6px; border-radius: 5px; background: var(--surface-alt); color: var(--ink-500); font-family: inherit; }
.pipeline-card-meta [data-status='done'] { color: var(--monitor); }
.pipeline-card-meta [data-status='running'] { color: var(--signal); }
.pipeline-card-meta [data-status='pending'] { color: var(--warn, var(--ink-500)); }
.pipeline-card-meta [data-status='failed'] { color: var(--danger); }
.pipeline-card h2 { margin: 7px 0 3px; font-size: 16px; font-weight: 650; }
.pipeline-card p, .pipeline-muted, .pipeline-row small { margin: 0; color: var(--ink-500); font-size: 12px; }
.pipeline-style-button { max-width: 100%; align-self: flex-start; padding-inline: 0; overflow: hidden; text-overflow: ellipsis; }
.pipeline-prompt { margin-block: var(--sp-2); }
.pipeline-prompt summary { cursor: pointer; color: var(--signal); }
.pipeline-prompt pre { margin-block: var(--sp-2); max-height: 240px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
.pipeline-card-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: auto; padding-top: 12px; }
.pipeline-render-options { display: grid; row-gap: var(--sp-3); margin-top: 10px; }
.pipeline-inline { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.pipeline-duration { --stepper-size: 26px; }
.pipeline-duration :deep(.ant-btn), .pipeline-duration :deep(.ant-input-number) { block-size: var(--stepper-size); }
.pipeline-duration :deep(.ant-btn) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  inline-size: var(--stepper-size);
  padding: 0;
}
.pipeline-duration :deep(.ant-input-number) { inline-size: 30px; }
.pipeline-duration :deep(.ant-input-number-input) { block-size: calc(var(--stepper-size) - 2px); padding: 0; text-align: center; }
.pipeline-inline :deep(.ant-checkbox-wrapper) { font-size: 12px; white-space: nowrap; }
.pipeline-output {
  scroll-margin-top: 74px;
  display: grid;
  grid-template-rows: auto 1fr;
  min-width: 0;
  min-height: 600px;
  padding: 16px 20px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
}
.pipeline-output > header { display: flex; justify-content: space-between; align-items: flex-end; flex-wrap: wrap; gap: 8px; }
.pipeline-output > header h2 { font-size: 20px; margin: 1px 0 0; }
.pipeline-totals { display: flex; flex-wrap: wrap; gap: 5px; }
.pipeline-totals :deep(.ant-tag) { margin: 0; border-radius: 999px; }
.pipeline-output :deep(.ant-tabs-nav) { margin-bottom: 0; }
.pipeline-output :deep(.ant-tabs-content-holder) { display: flex; }
.pipeline-output :deep(.ant-tabs-tabpane-active:has(> .ant-empty:only-child)) { display: grid; align-items: center; }
.pipeline-output :deep(.ant-empty) { padding-block: var(--sp-3); }
.pipeline-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 10px; min-height: 62px; padding-block: 9px; border-bottom: 1px solid var(--line); }
.pipeline-row:last-child { border-bottom: 0; }
.pipeline-row :deep(.ant-tag) { margin: 0; border-radius: 999px; }
.pipeline-row strong, .pipeline-row small { display: block; overflow-wrap: anywhere; }
.pipeline-log-row { padding: var(--sp-3) 0; border-bottom: 1px solid var(--line); }
.pipeline-log-row p { margin: 4px 0; }
.pipeline-log-row small { color: var(--ink-500); }
.pipeline-log-row :deep(.ant-space), .pipeline-log-row :deep(.ant-alert) { margin-top: 7px; }
.dialog-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.dialog-alert { margin-top: var(--sp-3); }
.dialog-select { width: 100%; }
.pipeline-script { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 58vh; overflow: auto; color: var(--ink-900); }
.pipeline-gallery { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; }
.pipeline-gallery article { display: grid; align-content: start; gap: 6px; padding: 12px; border: 1px solid var(--line); border-radius: var(--radius-md); }
.pipeline-gallery p, .pipeline-gallery small { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.pipeline-thumb { cursor: zoom-in; border: 0; padding: 0; border-radius: var(--radius-sm); overflow: hidden; background: var(--surface-alt); }
.pipeline-thumb img { display: block; width: 100%; height: 150px; object-fit: contain; }
.pipeline-player { display: block; width: 100%; max-height: 66vh; object-fit: contain; margin: 0 auto; }
@container (max-width: 740px) {
  .pipeline-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .pipeline-header {
    --header-height: 106px;
    --compact-height: 84px;
    grid-template: 'back heading' 'actions actions' / auto minmax(0, 1fr);
    row-gap: var(--sp-1);
  }
}
@container (max-width: 480px) { .pipeline-grid { grid-template-columns: minmax(0, 1fr); } }
</style>
