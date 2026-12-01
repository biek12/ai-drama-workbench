import { App } from 'ant-design-vue'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute } from 'vue-router'
import type { StoryboardProject } from '../../../../shared/materials'
import type { EpisodeReverseOptions } from '../../../../shared/drama-analysis'
import { storyboardOriginal, newPipelineProject, pipelineGenre, pipelineVideoPresets, workflowInProgress,
  type PipelineProject, type StoryboardWorkflow, type WorkflowLimit, type WorkflowSummary } from '../../../../shared/storyboard-workflow'
import { sourceStyle, systemStyles, type StylePreset } from '../../../../shared/style-presets'
import { materialRequest } from '../../api/materials'
import { mediaRequest } from '../../api/media'
import { errorMessage } from '../../api/settings'
import { styleRequest } from '../../api/style-presets'
import { ipcMode } from '../../utils/ipcRenderer.js'
import type ProjectAssetPanel from './ProjectAssetPanel.vue'
import { useRemakeLibrary } from './useRemakeLibrary'

/**
 * 剧本工厂详情页的状态与请求。
 * 持有流水线轮询；离开页面后停止轮询，并丢弃尚未写回的结果。
 */
export function useScriptFactoryDetailPage() {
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
  /** 当前剧目的流水线项目。进入页面时读取，保存项目信息或视频参数后更新。 */
  const project = ref(newPipelineProject(''))
  const suggestedGenre = computed(() => pipelineGenre({ ...project.value, genre: '' }))
  const currentGenre = computed(() => project.value.genre || suggestedGenre.value)
  /** 项目信息弹窗草稿。打开弹窗时从 project 复制，保存成功或关闭后不再单独保留。 */
  const draft = ref<PipelineProject>()
  const stylePresets = ref<StylePreset[]>([])
  const draftStyleKey = ref('')
  const stylesLoading = ref(false)
  const stylesError = ref('')
  /** 各分集工作流摘要。refreshRuns 按剧集顺序覆盖；页面已卸载或有更新的请求返回时丢弃结果。 */
  const runs = ref<WorkflowSummary[]>([])
  const episodeRuns = computed(() => {
    const records = new Map(runs.value.map((run) => [run.episode, run]))
    return episodes.value.map((episode) => ({ episode, run: records.get(episode.name) }))
  })
  const assetPanel = ref<InstanceType<typeof ProjectAssetPanel>>()
  const outputPanel = ref<HTMLElement>()
  /** 页面级错误。刷新、保存视频参数或批量处理失败时写入，关闭警告后清空。 */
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
  /** 顶栏是否收成紧凑态。跟随内容区滚动更新，滚动监听随 header 元素一起解除。 */
  const compactHeader = ref(false)
  const exportOpen = ref(false)
  const scriptOpen = ref(false)
  const productOpen = ref(false)
  const tab = ref(route.query.tab === 'assets' ? 'assets' : 'script')
  const reverseOpen = ref(route.query.tab === 'analysis')
  const reverseView = ref<'script' | 'assets'>('script')
  const reverseEpisode = ref(typeof route.query.episode === 'string' ? route.query.episode : undefined)
  const video = ref<{ title: string; url: string; at?: number }>()
  const image = ref<{ title: string; url: string }>()
  const target = ref<WorkflowLimit>()
  const selectedEpisodes = ref<string[]>([])
  /** 每集累计报价预算，单位是元。打开阶段弹窗时按已有报价抬高。 */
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
  /** Refresh expanded source scripts when the editor saves a user revision. */
  const scriptRevision = ref(0)
  const savedScript = ref('')
  const scriptEpisode = ref<string>()
  const scriptTitle = ref('')
  const scriptRun = ref<StoryboardWorkflow>()
  const scriptChanges = ref<NonNullable<NonNullable<StoryboardWorkflow['pipeline']>['adaptationSource']>>()
  const scriptShot = ref<string>()
  const scriptShotOptions = computed(() => {
    const run = scriptRun.value
    if (!run) return []
    const sceneByShot = new Map(run.reverseScript?.scenes.flatMap((scene, index) => scene.shotIds.map((id) => [id, index + 1] as const)))
    return run.shots.flatMap(({ id, beginSeconds }, index) => {
      if (beginSeconds === undefined) return []
      const scene = sceneByShot.get(id)
      const total = Math.floor(beginSeconds * 100)
      const minutes = Math.floor(total / 6000)
      const seconds = (total % 6000 / 100).toFixed(2).padStart(5, '0')
      return [{ value: id, label: `${scene ? '第 ' + scene + ' 场 · ' : ''}镜头 ${index + 1} · ${minutes}:${seconds}` }]
    })
  })
  /** 打开阅读时的剧本项目，供保存前核对是否被其他窗口改过。 */
  let scriptProject: StoryboardProject | undefined
  /** 剧本阅读、产物查看、工作流刷新的请求序号。只采纳各自最后一次结果。 */
  let scriptVersion = 0
  let productVersion = 0
  let runVersion = 0
  /** 页面已卸载。置位后停止轮询，并忽略其后返回的请求结果。 */
  let disposed = false
  /**
   * 流水线轮询句柄，由本页 onMounted 创建，onUnmounted 清除。
   * 仅当有分集正在处理、且当前没有提交或刷新时，按 pollIntervalMs 拉一次摘要。
   */
  let timer: number | undefined
  const pollIntervalMs = 2200
  /** 视频参数保存队列。连续修改串行提交，避免后发请求覆盖先发内容。 */
  let videoSettingsWrite: Promise<unknown> | undefined

  const working = (run?: Pick<WorkflowSummary, 'state'>) => workflowInProgress(run?.state)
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
  const labels: Partial<Record<WorkflowLimit, string>> = { script: '剧本反推', adaptation: '改编剧本与分镜', boards: '确认改编分镜',
    artwork: '生成改编素材', stills: '生成分镜画面', pipelineVideo: '生成分镜视频', pipelineExport: '合成成片' }
  const statusText = { queued: '排队中', running: '处理中', failed: '处理失败', done: '完成', pending: '待操作' }
  const ready = (key: WorkflowLimit, run?: WorkflowSummary) => key === 'adaptation' && run?.pipeline?.adaptationReview
    ? run.pipeline.adaptationReview.confirmed : run?.stageStates?.[key] === 'done' || key === 'script' && !!run?.scriptReady
  const complete = (key: WorkflowLimit) => episodes.value.length > 0 && episodes.value.every(({ name }) => ready(key, runs.value.find(({ episode }) => episode === name)))
  function stageStatus(...keys: WorkflowLimit[]) {
    const scoped = runs.value.filter((run) => run.through && keys.includes(run.through))
    if (scoped.some((run) => run.state === 'running' || run.state === 'pausing')) return 'running'
    if (scoped.some((run) => run.state === 'queued')) return 'queued'
    if (scoped.some((run) => run.state === 'failed')) return 'failed'
    return keys.some(complete) ? 'done' : 'pending'
  }
  function eligible(stage: WorkflowLimit, run?: WorkflowSummary): boolean {
    if (working(run)) return false
    if (stage === 'script') return true
    if (run?.state === 'failed' && !['cuts', 'whiteModel'].includes(run.through ?? '') && run.through !== stage) return false
    if (stage === 'adaptation') return !!run?.scriptReady &&
      (!run.pipeline?.adaptationReview || run.state === 'failed' && run.through === stage)
    if (run?.pipeline?.adaptationReview && !run.pipeline.adaptationReview.confirmed) return false
    if (stage === 'boards') return !!run?.pipeline?.adapted
    if (stage === 'artwork') return !!run?.pipeline?.assets
    if (stage === 'pipelineExport') return !!run?.pipeline?.videos && run.pipeline.videos === run.pipeline.boards
    return !!run?.pipeline?.boards
  }
  const targetOptions = computed(() => target.value ? episodeOptions.value.filter(({ value }) =>
    eligible(target.value!, runs.value.find(({ episode }) => episode === value))) : [])
  /** 所选分集已有报价的最高值，单位是元，用作本次预算下限。各集 budget 以微元存储。 */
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

  async function previewSource(episode: string, at?: number) {
    try {
      const url = await mediaRequest('controller/media/previewEpisode', selection(episode))
      if (!disposed) video.value = { title: episodeLabel(episode), url, at }
    } catch (cause) {
      void message.error(errorMessage(cause))
    }
  }

  function positionVideo(event: Event) {
    const player = event.currentTarget
    if (player instanceof HTMLVideoElement && video.value?.at !== undefined) player.currentTime = video.value.at
  }

  async function previewScriptShot() {
    const run = scriptRun.value
    const shot = run?.shots.find(({ id }) => id === scriptShot.value)
    if (run && shot) await previewSource(run.episode, shot.beginSeconds)
  }

  function openReverse(view: 'script' | 'assets' = 'script', episode?: string) {
    reverseView.value = view
    reverseEpisode.value = episode
    reverseOpen.value = true
  }

  function openStage(stage: WorkflowLimit) {
    target.value = stage
    const options = targetOptions.value.map(({ value }) => value)
    const requestedEpisode = route.query.episode
    const preferred = typeof requestedEpisode === 'string' && options.includes(requestedEpisode) ? requestedEpisode : undefined
    const pending = options.filter((episode) => !ready(stage, runs.value.find((run) => run.episode === episode)))
    selectedEpisodes.value = preferred ? [preferred] : pending.length ? pending : options
    repeat.value = options.length > 0 && !pending.length && stage !== 'pipelineExport'
    budget.value = Math.max(10, minBudget.value)
  }

  const closesTarget = (open: boolean) => { if (!open && !running.value) target.value = undefined }

  async function startEpisodes(through: WorkflowLimit, episodes: string[], micros: number, restart: boolean,
    analysis?: EpisodeReverseOptions) {
    if (running.value || !episodes.length) return
    running.value = true
    error.value = ''
    const failures: string[] = []
    try {
      await videoSettingsWrite
      for (const episode of episodes) {
        if (disposed) break
        const existing = runs.value.find((run) => run.episode === episode)
        if (!eligible(through, existing)) continue
        try {
          await materialRequest('controller/materials/startWorkflow', { ...selection(episode), style: existing?.style ?? 'source',
            budget: micros, through, restart, transcribe: demo ? undefined : analysis?.transcribe,
            analysisMode: demo ? undefined : analysis?.mode, scriptFormat: demo ? undefined : analysis?.format })
        } catch (cause) {
          failures.push(episode + ' · ' + errorMessage(cause))
        }
      }
      if (disposed) return
      if (through !== 'script') target.value = undefined
      if (through === 'pipelineExport') tab.value = 'final'
      if (through === 'adaptation') tab.value = 'shots'
      if (failures.length) {
        error.value = failures.join('；')
        if (through === 'script') void message.error(error.value)
      }
      await refreshRuns()
    } finally {
      running.value = false
    }
  }

  async function runStage() {
    if (!target.value || !budget.value || budget.value < minBudget.value || budget.value > 10000) return
    await startEpisodes(target.value, selectedEpisodes.value, Math.round(budget.value * 1_000_000), repeat.value)
  }

  function runReverse(episodes: string[], options: EpisodeReverseOptions, restart = false) {
    return startEpisodes('script', episodes, options.budget, restart, options)
  }

  async function exportOriginal(run: WorkflowSummary) {
    try { await materialRequest('controller/materials/exportDramaAnalysis', selection(run.episode)) }
    catch (cause) { void message.error(errorMessage(cause)) }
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
      scriptRun.value = kind === 'original' && record ? data[0] ?? undefined : undefined
      scriptChanges.value = kind === 'adapted' && record ? data[0]?.pipeline?.adaptationSource : undefined
      scriptShot.value = undefined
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
      scriptRevision.value++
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
        originalEvidence: { ...run.reverseScript, physicalCuts: run.physicalCuts, characters: run.characters,
          shots: run.shots.map(({ id, beginSeconds, endSeconds, atSeconds, grid, description, views, viewsMatchFrames, characters, characterEvidence }) =>
            ({ id, beginSeconds, endSeconds, atSeconds, frames: grid.map((frame) => frame.atSeconds), description, views, viewsMatchFrames, characters, characterEvidence })) },
        adaptationSource: run.pipeline?.adaptationSource,
        adaptationReview: run.pipeline?.adaptationReview, adaptation: run.pipeline?.adaptation,
        boards: run.pipeline?.boards.map(({ id, description, prompt, dialogue, assets, source, edit }) => ({ id, description, prompt, dialogue, assets, source, edit })),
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

  async function updateProduct(value: StoryboardWorkflow) {
    product.value = value
    await refreshRuns()
    await refreshOpenedProduct()
  }

  async function refreshOpenedProduct() {
    const item = product.value
    if (!productOpen.value || productPending.value || !item || !workflowInProgress(item.state)) return
    const current = runs.value.find(({ episode }) => episode === item.episode)
    if (current && (item.state !== current.state || item.queuePosition !== current.queuePosition)) await readProduct(productTab.value, item.episode)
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
    timer = window.setInterval(async () => {
      if (!runs.value.some(working) || running.value || refreshing.value) return
      await refreshRuns()
      await refreshOpenedProduct()
    }, pollIntervalMs)
  })
  onUnmounted(() => { disposed = true; window.clearInterval(timer) })

  return {
    adding, addEpisodes, assetPanel, budget, canExport, chooseRoleAsset, closeScript, closesTarget,
    compactHeader, complete, control, currentGenre, demo, download, draft, draftStyleKey, drama, dramaId,
    eligible, episodeLabel, episodeRuns, episodes, error, exportEpisode, exportFinal, exportOpen, exportOptions, exportOriginal,
    fullAdaptation, fullOriginal, header, image, imported, infoOpen, labels, logOpen, minBudget, openExport,
    openInfo, openReverse, openStage, outputPanel, positionVideo, previewScriptShot, previewSource, product, productOpen, productPending, productTab,
    production, project, projectStyle, ratioOptions, readError, readerCanSave, reading, readProduct, readScript,
    refresh, refreshing, repeat, reverseEpisode, reverseOpen, reverseView, runs, running, runReverse, runStage, saveInfo, saveScript, saving, scriptEpisode, scriptOpen,
    scriptChanges, scriptRevision, scriptShot, scriptShotOptions, scriptText, scriptTitle, selectedEpisodes, shareOpen, shareProject, showProjectAssets, sourceOpen,
    stageStatus, stageStyles, statusText, styleOptions, stylesError, stylesLoading, suggestedGenre, tab,
    target, targetOptions, title, totals, updateProduct, updateVideo, video, videoPresets, working,
  }
}
