<script setup lang="ts">
import {
  ArrowLeftOutlined, DownloadOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined, VideoCameraOutlined,
} from '@ant-design/icons-vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import type {
  MaterialRun, ShotNotes, StoryboardCharacter, StoryboardEpisode, StoryboardProject, StoryboardShot, StoryboardVideoQuote,
} from '../../../../../shared/materials'
import type { DramaDetail, OutputEpisodeSelection } from '../../../../../shared/production'
import { formatAIBalance } from '../../../api/licensing'
import { materialRequest } from '../../../api/materials'
import { mediaRequest } from '../../../api/media'
import { errorMessage } from '../../../api/settings'
import RouteButton from '../../../components/RouteButton.vue'
import AppearancePicker from '../../../components/AppearancePicker.vue'
import DesktopTitleBar from '../../../components/DesktopTitleBar.vue'
import { RouteName } from '../../../router/names'
import { useLoadingStore } from '../../../stores/loading'
import { useProductionStore } from '../../../stores/production'
import { ipcMode, isEE } from '../../../utils/ipcRenderer'
import StoryboardShotCard from './StoryboardShotCard.vue'
import { useEpisodeRail } from './useEpisodeRail'

const route = useRoute()
const production = useProductionStore()
const pageLoading = useLoadingStore()
const dramaId = String(route.params.dramaId)
const isPreview = ipcMode === 'mock'
const detail = ref<DramaDetail | null>()
const project = ref<StoryboardProject>()
const progress = ref<StoryboardEpisode[]>([])
const runs = ref<MaterialRun[]>([])
const shots = ref<StoryboardShot[]>([])
const synopsis = ref('')
const section = ref('shots')
const outputId = ref(typeof route.query.output === 'string' ? route.query.output : '')
const episode = ref('')
const filter = ref('')
const scriptEpisode = ref('')
const scriptDrafts = ref<Record<string, string>>({})
const character = ref<StoryboardCharacter>()
const loading = ref(false)
const loadingShots = ref(false)
const saving = ref(false)
const analyzing = ref(false)
const statusError = ref('')
const shotsError = ref('')
const actionError = ref('')
const editError = ref('')
const analysisConfirm = ref<OutputEpisodeSelection>()
const video = ref<{ title: string; url?: string; begin?: number; end?: number; error?: string }>()
const generation = ref<{ selection: OutputEpisodeSelection; index: number; prompt: string; duration: number; aspectRatio: string; useReference: boolean }>()
const quote = ref<StoryboardVideoQuote>()
const quoteBusy = ref(false)
const quoteError = ref('')
const rail = useEpisodeRail()
const { workspace } = rail
let timer: number | undefined
let live = true

const output = computed(() => detail.value?.outputs.find(({ id }) => id === outputId.value))
const outputOptions = computed(() => detail.value?.outputs.map(({ id, name }) => ({ value: id, label: name })) ?? [])
const title = computed(() => detail.value?.drama.outputTitle.trim() || detail.value?.drama.name || '分镜演算台')
const episodes = computed(() => output.value?.episodes ?? detail.value?.drama.episodes ?? [])
const scriptOptions = computed(() => [
  { value: '', label: '全剧剧本' },
  ...episodes.value.map(({ name }) => ({ value: JSON.stringify([outputId.value, name]), label: name })),
])
const scriptDraft = computed({
  get: () => scriptDrafts.value[scriptEpisode.value] ?? savedScript(scriptEpisode.value),
  set: (value) => { scriptDrafts.value[scriptEpisode.value] = value },
})
const currentScript = computed(() => savedScript(JSON.stringify([outputId.value, episode.value])) || project.value?.script || '')
const episodeProgress = computed(() => new Map(progress.value.filter((item) => item.outputId === outputId.value).map((item) => [item.episode, item])))
const activeProgress = computed(() => episodeProgress.value.get(episode.value))
const done = computed(() => [...episodeProgress.value.values()].filter((item) => item.state === 'done' && episodes.value.some(({ name }) => name === item.episode)).length)
const visibleEpisodes = computed(() => {
  const term = filter.value.trim().toLowerCase()
  return episodes.value.map(({ name }, index) => ({ name, number: index + 1 }))
    .filter(({ name }) => name.toLowerCase().includes(term))
})
const selection = computed<OutputEpisodeSelection | undefined>(() => output.value && episode.value
  ? { dramaId, outputId: output.value.id, episode: episode.value } : undefined)
const versionRuns = computed(() => runs.value.filter(({ shot }) => shot?.outputId === outputId.value && shot.episode === episode.value))
const busyAnalysis = computed(() => analyzing.value || runs.value.some(({ kind, state }) => kind === 'storyboard' && state === 'working'))
const navigation = [
  { key: 'shots', label: '分镜演算台' }, { key: 'scripts', label: '剧本库' },
  { key: 'characters', label: '角色一致性' }, { key: 'tasks', label: '任务' },
]
const ratios = ['9:16', '16:9', '1:1'].map((ratio) => ({ value: ratio, label: ratio }))
const runLabels = { working: '处理中', done: '已完成', partial: '部分完成', failed: '失败' }
const runColors = { working: 'processing', done: 'success', partial: 'warning', failed: 'error' }

function shotKey(index: number) {
  return JSON.stringify([outputId.value, episode.value, index])
}

function notesFor(shot: StoryboardShot, index: number): ShotNotes {
  return project.value?.shots[shotKey(index)] ?? {
    description: shot.description, prompt: shot.prompt ?? '', dialogue: '', sound: '', characters: [], checks: [],
  }
}

async function refresh(full = false) {
  if (loading.value) return
  const finish = full ? pageLoading.begin() : undefined
  loading.value = true
  statusError.value = ''
  try {
    const request = { dramaId }
    const [status, jobs] = await Promise.all([
      materialRequest('controller/materials/storyboardProgress', request),
      materialRequest('controller/materials/list', { ...request, scope: 'storyboard' }),
      ...(full ? [loadDrama(), loadProject()] : []),
    ])
    progress.value = status
    runs.value = jobs
  } catch (cause) {
    statusError.value = errorMessage(cause)
  } finally {
    loading.value = false
    finish?.()
  }
}

async function loadDrama() {
  detail.value = await production.readDrama(dramaId)
  if (!detail.value) return
  if (!detail.value.outputs.some(({ id }) => id === outputId.value)) outputId.value = detail.value.outputs.at(-1)?.id ?? ''
  const info = await materialRequest('controller/materials/inspect', { dramaId })
  synopsis.value = info.synopsis?.text ?? ''
}

async function loadProject() {
  if (project.value) return
  project.value = await materialRequest('controller/materials/getStoryboardProject', { dramaId })
}

watch(episodes, (next) => {
  if (!next.some(({ name }) => name === episode.value)) episode.value = next[0]?.name ?? ''
}, { immediate: true })
watch(scriptOptions, (next) => {
  if (!next.some(({ value }) => value === scriptEpisode.value)) scriptEpisode.value = ''
})

watch([() => selection.value?.outputId, episode, () => activeProgress.value?.state === 'done' ? activeProgress.value.runId : undefined],
  async ([, , runId], _, onCleanup) => {
    shots.value = []
    shotsError.value = ''
    loadingShots.value = Boolean(selection.value && runId)
    if (!selection.value || !runId) return
    const finish = pageLoading.begin()
    let stale = false
    onCleanup(() => {
      stale = true
      finish()
    })
    try {
      const result = await materialRequest('controller/materials/readStoryboard', selection.value)
      if (!stale) shots.value = result
    } catch (cause) {
      if (!stale) shotsError.value = errorMessage(cause)
    } finally {
      if (!stale) loadingShots.value = false
      finish()
    }
  }, { immediate: true })

async function analyze() {
  const input = analysisConfirm.value
  if (!input || busyAnalysis.value) return
  analysisConfirm.value = undefined
  actionError.value = ''
  analyzing.value = true
  try {
    const run = await materialRequest('controller/materials/start', { ...input, kind: 'storyboard' })
    runs.value = [run, ...runs.value.filter(({ id }) => id !== run.id)]
    if (run.state === 'failed') actionError.value = run.message || '分镜分析失败'
    await refresh()
  } catch (cause) {
    actionError.value = errorMessage(cause)
  } finally {
    analyzing.value = false
  }
}

async function saveProject(changes: Partial<StoryboardProject>): Promise<boolean> {
  if (!project.value || saving.value) return false
  saving.value = true
  editError.value = ''
  actionError.value = ''
  try {
    const next: StoryboardProject = JSON.parse(JSON.stringify({ ...project.value, ...changes }))
    project.value = await materialRequest('controller/materials/saveStoryboardProject', { dramaId, project: next })
    return true
  } catch (cause) {
    editError.value = errorMessage(cause)
    actionError.value = editError.value
    return false
  } finally {
    saving.value = false
  }
}

async function saveNotes(index: number, notes: ShotNotes, saved?: () => void) {
  if (await saveProject({ shots: { ...project.value?.shots, [shotKey(index)]: notes } })) saved?.()
}

function savedScript(key: string) {
  return (key ? project.value?.scripts?.[key] : project.value?.script) ?? ''
}

async function saveScript() {
  const key = scriptEpisode.value
  const script = scriptDraft.value
  const changes = key ? { scripts: { ...project.value?.scripts, [key]: script } } : { script }
  if (await saveProject(changes) && scriptDrafts.value[key] === script) delete scriptDrafts.value[key]
}

function editCharacter(item?: StoryboardCharacter) {
  editError.value = ''
  character.value = item ? { ...item } : { id: crypto.randomUUID(), name: '', appearance: '', wardrobe: '' }
}

async function saveCharacter() {
  if (!character.value || !project.value) return
  const next = { ...character.value, name: character.value.name.trim() }
  if (!next.name) {
    editError.value = '请输入角色名称'
    return
  }
  const existing = project.value.characters
  const characters = existing.some(({ id }) => id === next.id) ? existing.map((item) => item.id === next.id ? next : item) : [...existing, next]
  if (await saveProject({ characters })) character.value = undefined
}

async function playSource(shot?: StoryboardShot) {
  if (!selection.value) return
  const pending = {
    title: shot ? episode.value + ' · 原镜头' : episode.value,
    begin: shot?.beginSeconds ?? shot?.atSeconds, end: shot?.endSeconds,
  }
  video.value = pending
  const pendingVideo = video.value
  try {
    const url = await mediaRequest('controller/media/previewEpisode', selection.value)
    if (video.value === pendingVideo) video.value = { ...pending, url }
  } catch (cause) {
    if (video.value === pendingVideo) video.value = { ...pending, error: errorMessage(cause) }
  }
}

async function playGenerated(id: string) {
  video.value = { title: '生成镜头' }
  const pending = video.value
  try {
    const url = await materialRequest('controller/materials/previewShotVideo', { id })
    if (video.value === pending) video.value = { ...pending, url }
  } catch (cause) {
    if (video.value === pending) video.value = { ...pending, error: errorMessage(cause) }
  }
}

function seekVideo(event: Event) {
  const player = event.target as HTMLVideoElement
  if (video.value?.begin !== undefined) player.currentTime = video.value.begin
  void player.play().catch(() => undefined)
}

function stopAtEnd(event: Event) {
  if (video.value?.end === undefined) return
  const player = event.target as HTMLVideoElement
  if (player.currentTime >= video.value.end) player.pause()
}

function openGeneration(index: number, prompt: string) {
  if (!selection.value) return
  const shot = shots.value[index]
  const seconds = shot?.beginSeconds !== undefined && shot.endSeconds !== undefined ? shot.endSeconds - shot.beginSeconds : 3
  quoteError.value = ''
  generation.value = { selection: selection.value, index, prompt, duration: Math.min(12, Math.max(2, Math.round(seconds))), aspectRatio: '9:16', useReference: false }
}

async function nextGeneration() {
  const input = generation.value
  if (!input || quoteBusy.value || !input.prompt.trim()) return
  quoteBusy.value = true
  quoteError.value = ''
  try {
    if (quote.value) {
      const run = await materialRequest('controller/materials/confirmShotVideo', { id: quote.value.id })
      runs.value = [run, ...runs.value.filter(({ id }) => id !== run.id)]
      quote.value = undefined
      generation.value = undefined
      if (run.state === 'failed') actionError.value = run.message || '视频生成失败'
      await refresh()
    } else {
      const next = await materialRequest('controller/materials/quoteShotVideo', {
        ...input.selection, index: input.index, prompt: input.prompt, duration: input.duration, aspectRatio: input.aspectRatio, useReference: input.useReference,
      })
      if (live) quote.value = next
      else await materialRequest('controller/materials/discardShotVideo', { id: next.id })
    }
  } catch (cause) {
    quoteError.value = errorMessage(cause)
  } finally {
    quoteBusy.value = false
  }
}

function closeGeneration() {
  const id = quote.value?.id
  quote.value = undefined
  generation.value = undefined
  if (id) void materialRequest('controller/materials/discardShotVideo', { id }).catch(() => undefined)
}

async function openResult(id: string) {
  actionError.value = ''
  try { await materialRequest('controller/materials/open', { id }) }
  catch (cause) { actionError.value = errorMessage(cause) }
}

function exportShots() {
  const contents = JSON.stringify({
    title: title.value, version: output.value?.name, episode: episode.value, script: currentScript.value,
    characters: project.value?.characters,
    shots: shots.value.map(({ atSeconds, beginSeconds, endSeconds, scene, roles, grid }, index) => ({
      number: index + 1, atSeconds, beginSeconds, endSeconds, scene, roles, gridSeconds: grid.map((still) => still.atSeconds),
      ...notesFor(shots.value[index]!, index),
    })),
  }, null, 2)
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${title.value}-${episode.value.replace(/\.[^.]+$/, '')}-分镜.json`.replace(/[<>:"/\\|?*]/g, '_')
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

onMounted(() => {
  void refresh(true)
  timer = window.setInterval(() => { if (!document.hidden) void refresh() }, 4000)
})
onUnmounted(() => {
  live = false
  window.clearInterval(timer)
  closeGeneration()
})
</script>

<template>
    <div class="story-workbench">
      <header class="storyboard-header">
        <div class="workbench-nav" :class="{ 'workbench-nav--desktop window-header': isEE }">
          <nav aria-label="演算台导航" class="window-interactive">
            <button v-for="item in navigation" :key="item.key" type="button" :aria-current="section === item.key ? 'page' : undefined"
              @click="section = item.key">{{ item.label }}</button>
          </nav>
          <a-space wrap class="workbench-nav-actions window-interactive">
            <AppearancePicker />
            <RouteButton :to="{ name: RouteName.dramaDetail, params: { dramaId }, query: { tab: 'storyboard' } }" size="small">
              <ArrowLeftOutlined /> 返回剧目详情
            </RouteButton>
          </a-space>
          <DesktopTitleBar v-if="isEE" integrated />
        </div>
        <div class="workbench-toolbar">
          <div class="workbench-title">
            <h1>{{ title }}</h1>
          </div>
          <a-space wrap>
            <a-button :loading="loading" size="small" @click="refresh(true)" aria-label="刷新工作台"><ReloadOutlined /></a-button>
            <template v-if="section === 'shots'">
              <a-button size="small" :disabled="!selection" @click="playSource()"><PlayCircleOutlined /> 预览成片</a-button>
              <a-button size="small" :disabled="!shots.length" @click="exportShots"><DownloadOutlined /> 导出分镜</a-button>
              <a-button size="small" type="primary" :disabled="!selection || busyAnalysis || loadingShots || !!shots.length" :loading="analyzing"
                @click="analysisConfirm = selection">{{ activeProgress?.state === 'failed' ? '重新分析' : '分析分镜' }}</a-button>
            </template>
          </a-space>
        </div>
      </header>
      <a-alert v-if="statusError || actionError" class="workbench-alert" type="error" show-icon :message="statusError || actionError" />
      <a-empty v-if="detail === null" description="找不到这部剧" />
      <div v-else-if="section === 'shots'" ref="workspace" class="shot-workspace section-reveal"
        :class="{ 'is-resizing': rail.dragging.value }"
        :style="{ '--episode-width': rail.railWidth.value + 'px', '--divider-width': rail.dividerWidth + 'px' }">
        <aside id="storyboard-episode-rail" class="episode-rail" aria-label="分集选择">
          <div class="rail-heading"><h2>分集</h2><span>{{ done }} / {{ episodes.length }} 已分析</span></div>
          <div class="rail-filters">
            <a-select v-if="outputOptions.length" v-model:value="outputId" :options="outputOptions" aria-label="成片版本" size="small" />
            <a-input v-model:value="filter" placeholder="搜索分集" aria-label="搜索分集" allow-clear size="small" />
          </div>
          <div class="episode-nav">
            <button v-for="item in visibleEpisodes" :key="item.name" type="button" :aria-current="episode === item.name ? 'true' : undefined" @click="episode = item.name">
              <span class="episode-number" aria-hidden="true">{{ String(item.number).padStart(2, '0') }}</span>
              <span class="episode-name" :title="item.name">{{ item.name }}</span>
              <i :class="episodeProgress.get(item.name)?.state" :aria-label="episodeProgress.get(item.name)?.state === 'done' ? '已分析' : '待完成'"></i>
            </button>
            <p v-if="!visibleEpisodes.length">暂无分集</p>
          </div>
        </aside>
        <div class="episode-divider" role="separator" tabindex="0"
          aria-label="调整分集栏宽度" aria-orientation="vertical" aria-controls="storyboard-episode-rail"
          :aria-valuemin="rail.minimum" :aria-valuemax="rail.maximum.value" :aria-valuenow="rail.railWidth.value"
          @pointerdown="rail.start" @pointermove="rail.move" @pointerup="rail.end" @pointercancel="rail.end"
          @lostpointercapture="rail.end" @keydown="rail.resizeByKey" @dblclick="rail.reset" />
        <main class="shot-main">
          <header class="shot-summary">
            <div><h2>{{ episode || '分集分镜' }}</h2><span v-if="output">{{ output.name }}</span></div>
            <a-tag :color="activeProgress?.state === 'done' ? 'success' : activeProgress?.state === 'working' ? 'processing' : activeProgress?.state === 'failed' ? 'error' : undefined">
              {{ shots.length ? shots.length + ' 个镜头' : activeProgress?.state === 'working' || analyzing ? '分镜分析中'
                : activeProgress?.state === 'failed' ? '分析失败' : activeProgress?.state === 'done' ? '已分析' : selection ? '待分析' : '等待转码' }}
            </a-tag>
          </header>
          <a-alert v-if="shotsError" type="warning" show-icon :message="shotsError" />
          <a-spin v-if="loadingShots || loading && !detail" class="shots-empty" />
          <section v-else-if="!shots.length" class="shots-empty shots-empty-state" aria-label="当前分集的分镜状态">
            <div class="shots-empty-icon"><VideoCameraOutlined aria-hidden="true" /></div>
            <h3>{{ selection && activeProgress?.state === 'done' ? '镜头结果暂不可读' : selection && busyAnalysis ? '正在分析分镜' : '该集暂无分镜' }}</h3>
            <p>{{ !selection ? '完成转码后可在此分析分镜。' : busyAnalysis ? '可在「任务」中查看处理进度。'
              : activeProgress?.state === 'done' ? '刷新工作台后可重新读取镜头。' : '分析后可查看镜头、四宫格和画面提示词。' }}</p>
            <RouteButton v-if="!selection && detail" size="small"
              :to="{ name: RouteName.dramaDetail, params: { dramaId } }">查看剧集</RouteButton>
          </section>
          <StoryboardShotCard v-for="(shot, index) in shots" :key="shotKey(index)" :shot="shot" :index="index" :notes="notesFor(shot, index)"
            :runs="versionRuns.filter((run) => run.shot?.index === index)" :characters="project?.characters ?? []" :script="currentScript" :saving="saving"
            @preview="(kind, id) => kind === 'source' ? playSource(shot) : id && playGenerated(id)"
            @save="(notes, saved) => saveNotes(index, notes, saved)" @generate="openGeneration(index, $event)" />
        </main>
      </div>
      <main v-else :key="section" class="workbench-section section-reveal">
        <template v-if="section === 'scripts'">
          <header><h2>剧本库</h2><a-space wrap>
            <a-select v-model:value="scriptEpisode" :options="scriptOptions" aria-label="剧本范围" class="script-select" />
            <a-button :disabled="!synopsis || !!scriptDraft.trim()" @click="scriptDraft = synopsis">带入剧情简介</a-button>
            <a-button type="primary" :disabled="!project || scriptDraft === savedScript(scriptEpisode)" :loading="saving" @click="saveScript">保存剧本</a-button>
          </a-space></header>
          <a-textarea v-model:value="scriptDraft" aria-label="剧本文本" placeholder="粘贴分集剧本或原文，保存后可在镜头中对照阅读。" :rows="18" :maxlength="50000" show-count />
        </template>
        <template v-else-if="section === 'characters'">
          <header><h2>角色一致性</h2><a-button type="primary" :disabled="!project" @click="editCharacter()"><PlusOutlined /> 添加角色</a-button></header>
          <a-empty v-if="!project?.characters.length" description="添加角色的外观与服装资料，编辑镜头时可关联角色。" />
          <div v-else class="character-grid">
            <article v-for="item in project.characters" :key="item.id">
              <header><h3>{{ item.name }}</h3><a-button size="small" type="link" @click="editCharacter(item)">编辑</a-button></header>
              <dl><dt>外观</dt><dd>{{ item.appearance || '待补充' }}</dd><dt>服装与道具</dt><dd>{{ item.wardrobe || '待补充' }}</dd></dl>
            </article>
          </div>
        </template>
        <template v-else>
          <header><h2>任务</h2><span>{{ runs.filter(({ state }) => state === 'working').length }} 个处理中</span></header>
          <a-empty v-if="!runs.length" description="暂无分镜分析或镜头视频任务" />
          <a-list v-else :data-source="runs" :pagination="{ pageSize: 15, hideOnSinglePage: true }" size="small">
            <template #renderItem="{ item }">
              <a-list-item>
                <div class="task-info">
                  <strong>{{ item.kind === 'shot_video' ? item.shot?.episode + ' · 镜头 ' + (item.shot?.index + 1) : '分镜分析' }}</strong>
                  <span>{{ new Date(item.createdAt).toLocaleString('zh-CN') }}{{ item.message ? ' · ' + item.message : '' }}</span>
                </div>
                <a-space wrap>
                  <a-tag :color="runColors[item.state as keyof typeof runColors]">{{ runLabels[item.state as keyof typeof runLabels] }}</a-tag>
                  <a-button v-if="item.kind === 'shot_video' && item.state === 'done'" type="link" size="small" @click="playGenerated(item.id)">播放</a-button>
                  <a-button v-if="item.directory && (item.state === 'done' || item.state === 'partial')" type="link" size="small" @click="openResult(item.id)">打开成果</a-button>
                </a-space>
              </a-list-item>
            </template>
          </a-list>
        </template>
      </main>
    </div>

    <a-modal :open="!!analysisConfirm" title="分析当前分集" ok-text="确认分析" cancel-text="取消"
      @ok="analyze" @cancel="analysisConfirm = undefined">
      <p>将从 {{ analysisConfirm?.episode }} 提取两个镜头和四宫格，并上传主画面进行 AI 画面分析。费用从 AI 余额扣除。</p>
    </a-modal>
    <a-modal :open="!!character" title="角色资料" ok-text="保存" cancel-text="取消" :confirm-loading="saving"
      @ok="saveCharacter" @cancel="character = undefined">
      <a-alert v-if="editError" type="error" show-icon :message="editError" />
      <a-form v-if="character" layout="vertical">
        <a-form-item label="角色名称"><a-input v-model:value="character.name" :maxlength="100" /></a-form-item>
        <a-form-item label="外观"><a-textarea v-model:value="character.appearance" :maxlength="2000" :rows="3" /></a-form-item>
        <a-form-item label="服装与道具"><a-textarea v-model:value="character.wardrobe" :maxlength="2000" :rows="3" /></a-form-item>
      </a-form>
    </a-modal>
    <a-modal :open="!!video" :title="video?.title" :width="840" :footer="null" destroy-on-close @cancel="video = undefined">
      <a-alert v-if="video?.error" type="warning" show-icon :message="video.error" />
      <video v-else-if="video?.url" :src="video.url" class="preview-video" controls playsinline
        @loadedmetadata="seekVideo" @timeupdate="stopAtEnd" @error="video = { title: video.title, error: '视频无法播放，请检查成片文件' }" />
      <a-spin v-else />
    </a-modal>
    <a-modal :open="!!generation" :title="quote ? '确认镜头视频费用' : '生成镜头视频'" :confirm-loading="quoteBusy"
      :ok-text="quote ? '确认费用并生成' : '获取报价'" cancel-text="取消" :closable="!quoteBusy" :mask-closable="!quoteBusy" :keyboard="!quoteBusy"
      :cancel-button-props="{ disabled: quoteBusy }" :ok-button-props="{ disabled: !generation?.prompt.trim() || !generation?.duration || isPreview }"
      @ok="nextGeneration" @cancel="closeGeneration">
      <a-alert v-if="quoteError" type="error" show-icon :message="quoteError" />
      <template v-if="quote">
        <p>最高费用 {{ formatAIBalance(quote.amount) }} · 报价有效至 {{ new Date(quote.expiresAt).toLocaleTimeString('zh-CN') }}</p>
      </template>
      <a-form v-else-if="generation" layout="vertical">
        <a-alert v-if="isPreview" type="info" show-icon message="请在桌面版提交镜头视频任务。" />
        <a-form-item label="生成提示词"><a-textarea v-model:value="generation.prompt" :maxlength="4000" :rows="4" /></a-form-item>
        <a-form-item label="时长（秒）"><a-input-number v-model:value="generation.duration" :min="2" :max="12" :precision="0" /></a-form-item>
        <a-form-item label="画幅"><a-select v-model:value="generation.aspectRatio" :options="ratios" /></a-form-item>
        <a-checkbox v-model:checked="generation.useReference">上传主画面作为云端生成的参考图</a-checkbox>
      </a-form>
    </a-modal>
</template>

<style scoped>
.story-workbench { display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: hidden; background: var(--paper); color: var(--ink-900); font-size: 13px; }
.storyboard-header { --header-inset: var(--sp-5); flex: 0 0 auto; padding: 0 var(--header-inset) var(--sp-3); border-block-end: 1px solid var(--line); background: var(--surface); }
.workbench-nav, .workbench-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sp-2); }
.workbench-nav { background: var(--surface); }
.workbench-nav { min-height: 48px; }
.workbench-nav--desktop { height: var(--desktop-header-height); min-height: 0; flex-wrap: nowrap; margin-inline: calc(-1 * var(--header-inset)); padding-inline-start: var(--header-inset); }
.workbench-nav--desktop .workbench-nav-actions { margin-inline-start: auto; }
.workbench-nav nav { display: flex; flex-wrap: wrap; gap: var(--sp-3); }
.workbench-nav nav button { position: relative; padding: var(--sp-3) var(--sp-2); background: transparent; border: 0; color: var(--ink-500); font: inherit; cursor: pointer; transition: color 180ms ease, background-color 180ms ease; }
.workbench-nav nav button::after { content: ''; position: absolute; inset: auto var(--sp-2) 2px; height: 2px; border-radius: 999px; background: var(--loading-color, var(--signal)); transform: scaleX(0); transition: transform 220ms var(--motion-ease); }
.workbench-nav nav button:hover { color: var(--ink-900); background-color: var(--surface-alt); border-radius: var(--radius-md); }
.workbench-nav nav button[aria-current=page] { color: var(--signal); font-weight: 700; }
.workbench-nav nav button[aria-current=page]::after { transform: scaleX(1); }
.workbench-toolbar { min-height: 54px; padding: var(--sp-2) var(--sp-4); border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface); background-image: var(--overview-background, none); }
.workbench-title { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--sp-2); min-width: 0; }
.workbench-title h1 { margin: 0; font-size: 20px; overflow-wrap: anywhere; }
.rail-heading span, .shot-summary span:not(.ant-tag), .workbench-section header > span { color: var(--ink-500); }
.workbench-alert { margin: var(--sp-3) var(--sp-4) 0; }
.shot-workspace { display: grid; grid-template-columns: var(--episode-width) var(--divider-width) minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); flex: 1; min-height: 0; margin: var(--sp-3) var(--sp-5) var(--sp-4); overflow: hidden; border: 1px solid var(--line); border-radius: var(--radius-lg); background: var(--surface); box-shadow: var(--card-shadow); }
.episode-rail { display: flex; flex-direction: column; min-width: 0; min-height: 0; padding: var(--sp-3); background: var(--surface); }
.episode-divider { position: relative; cursor: col-resize; touch-action: none; }
.episode-divider::before { content: ''; position: absolute; inset: 0 auto 0 calc(50% - .5px); width: 1px; background: var(--line-strong); }
.episode-divider:hover::before, .episode-divider:focus-visible::before, .is-resizing .episode-divider::before { width: 2px; background: var(--signal); }
.episode-divider:focus-visible { outline-offset: -2px; }
.is-resizing, .is-resizing * { cursor: col-resize; }
.rail-heading { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--sp-1); }
.rail-heading h2 { margin: 0; font-size: 14px; }
.rail-heading span { font-size: 12px; }
.rail-filters { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-2); margin-block: var(--sp-3); }
.episode-nav { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: var(--sp-1); min-height: 0; overflow: hidden auto; }
.episode-nav button { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-2); min-width: 0; padding: var(--sp-2); border: 1px solid transparent; border-radius: var(--radius-md); background: transparent; color: var(--ink-500); text-align: left; cursor: pointer; }
.episode-nav button:hover { background: var(--surface-alt); color: var(--ink-900); }
.episode-nav button[aria-current=true] { border-color: var(--line); background: var(--signal-soft); color: var(--ink-900); }
.episode-nav button:focus-visible { outline-offset: -2px; }
.episode-number { flex: 0 0 25px; color: var(--ink-500); font-size: 11px; font-variant-numeric: tabular-nums; }
.episode-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.episode-nav i { flex-shrink: 0; width: 6px; height: 6px; border-radius: 50%; background: var(--line-strong); }
.episode-nav i.done { background: var(--monitor); }
.episode-nav i.working { background: var(--info); }
.episode-nav i.failed { background: var(--danger); }
.shot-main { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: var(--sp-3); min-width: 0; min-height: 0; overflow: auto; padding: var(--sp-4); container-type: inline-size; background: var(--surface-alt); }
.shot-summary { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-3); padding: var(--sp-3); border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface); }
.shot-summary > div { min-width: 0; overflow-wrap: anywhere; }
.shot-summary h2 { margin: 0; font-size: 15px; overflow-wrap: anywhere; }
.shot-summary .ant-tag { margin-inline-end: 0; }
.shots-empty { min-height: 210px; padding: var(--sp-10) var(--sp-3); }
.shots-empty-state { justify-items: center; display: grid; align-content: start; gap: var(--sp-2); margin: 0; color: var(--ink-900); text-align: center; }
.shots-empty-icon { display: grid; place-items: center; width: 48px; aspect-ratio: 1; border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--surface); color: var(--signal); font-size: 20px; }
.shots-empty-state h3 { margin: var(--sp-1) 0 0; font-size: 16px; }
.shots-empty-state p { margin: 0 0 var(--sp-1); color: var(--ink-500); }
.workbench-section { flex: 1; min-height: 0; overflow: auto; width: min(100%, 1180px); margin: 0 auto; padding: var(--sp-6); }
.workbench-section header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sp-3); margin-bottom: var(--sp-4); }
.workbench-section h2 { margin: 0; font-size: 18px; }
.script-select { min-width: 140px; }
.character-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(245px, 100%), 1fr)); gap: var(--sp-3); }
.character-grid article { padding: var(--sp-4); background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); }
.character-grid h3, .character-grid dl { margin: 0; }
.character-grid dt { color: var(--ink-500); }
.character-grid dd { margin: var(--sp-1) 0 var(--sp-2); white-space: pre-wrap; overflow-wrap: anywhere; }
.task-info { display: grid; gap: var(--sp-1); }
.task-info span { color: var(--ink-500); font-size: 12px; }
.preview-video { width: 100%; max-height: 68vh; background: var(--media-background); }
@media (max-width: 760px) {
  .storyboard-header { --header-inset: var(--sp-3); }
  .shot-workspace { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, min(200px, 35%)) minmax(0, 1fr); margin-inline: var(--sp-3); }
  .episode-rail { border-bottom: 1px solid var(--line); }
  .episode-divider { display: none; }
}
</style>
