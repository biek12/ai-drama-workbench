<script setup lang="ts">
import { Drawer as ADrawer, Image as AImage, Segmented as ASegmented } from 'ant-design-vue'
import { computed, onUnmounted, ref, watch } from 'vue'
import { assetKinds, type AssetGeneration, type AssetSourceSelection, type CharacterAnalysisJob, type OriginalAsset, type ProjectSourceAsset } from '../../../../shared/personal-assets'
import { reverseTimecode } from '../../../../shared/reverse-script-cards'
import { assetRequest } from '../../api/personal-assets'
import { canvasRequest } from '../../api/storyboard-canvas'
import { errorMessage } from '../../api/settings'
import AssetAnalysisProfile from './AssetAnalysisProfile.vue'

const props = defineProps<{ dramaId: string; automaticRunning?: boolean; initialJobId?: string }>()
const emit = defineEmits<{ accepted: [] }>()
const entries = ref<ProjectSourceAsset[]>([])
const loading = ref(false)
const error = ref('')
const filter = ref<ProjectSourceAsset['kind']>('person')
const current = ref<ProjectSourceAsset>()
const grouping = ref(false)
const target = ref('')
const phase = ref<'select' | 'quote' | 'results'>('results')
const chosen = ref<{ assetId: string; stateId: string }[]>([])
const states = ref<Record<string, string>>({})
const details = ref<Record<string, OriginalAsset>>({})
const descriptions = ref<Record<string, string>>({})
const wardrobes = ref<Record<string, string>>({})
const identities = ref<Record<string, string>>({})
const jobs = ref<AssetGeneration[]>([])
const quoteIds = ref<string[]>([])
const retries = ref<Record<string, string>>({})
const busy = ref(false)
const inspected = ref<ProjectSourceAsset>()
const candidate = ref<AssetGeneration>()
const previews = ref<string[]>([])
const detailError = ref('')
const candidateError = ref('')
const analysisErrors = ref<Record<string, string>>({})
const selectAfterAnalysis = new Set<string>()
let revision = 0
let pollTimer: number | undefined
let disposed = false
let refreshPending = false

const kinds = ['person', 'scene', 'prop'] as const
const kindOptions = computed(() => kinds.map((kind) => ({
  value: kind,
  label: `${assetKinds[kind].label} ${entries.value.filter((item) => item.kind === kind).length}`,
})))
const visible = computed(() => entries.value.filter(({ kind }) => kind === filter.value))
const groupOptions = computed(() => entries.value.filter(({ id, kind }) => id !== current.value?.id && kind === current.value?.kind)
  .map(({ id, name, episodes }) => ({ value: id, label: `${name} · ${episodes.join('、')}` })))
function selection(asset: ProjectSourceAsset, state = states.value[asset.id]): AssetSourceSelection {
  const { canvasId, sourceId, stateId } = asset.states.find(({ selection }) =>
    selection.stateId === state)?.selection ?? asset.selection
  return { canvasId, sourceId, stateId }
}
function checked(assetId: string, stateId = '') {
  return chosen.value.some((item) => item.assetId === assetId && item.stateId === stateId)
}
function choose(asset: ProjectSourceAsset, enabled: boolean, stateId = '') {
  const key = asset.kind === 'person' ? stateId : ''
  if (enabled && !checked(asset.id, key)) chosen.value.push({ assetId: asset.id, stateId: key })
  if (!enabled) chosen.value = chosen.value.filter((item) => item.assetId !== asset.id || item.stateId !== key)
}
const sourceKey = ({ canvasId, sourceId, stateId }: AssetSourceSelection) => JSON.stringify([canvasId, sourceId, stateId ?? ''])
const price = (micros: number) => (micros / 1_000_000).toLocaleString('zh-CN', { maximumFractionDigits: 6 })
const activeQuotes = computed(() => quoteIds.value.flatMap((id) => jobs.value.find((job) => job.id === id) ?? []))
const currentJobs = computed(() => {
  const replacing = new Set(jobs.value.filter(({ state }) => state === 'working').map(({ regenerateFrom }) => regenerateFrom))
  return jobs.value.filter(({ id, state, expiresAt }) => state !== 'canceled' && (state === 'succeeded' || !replacing.has(id)) &&
    (state !== 'quoted' || Date.parse(expiresAt) > Date.now()))
})
const jobKind = (job: AssetGeneration) => job.kind ?? entries.value.find((asset) => matches(asset, job))?.kind
const visibleJobs = computed(() => currentJobs.value.filter((job) => filter.value === jobKind(job)))
const reviewKinds = computed(() => kinds.map((kind) => ({
  value: kind,
  label: `${assetKinds[kind].label} ${currentJobs.value.filter((job) => job.state === 'awaiting_review' && kind === jobKind(job)).length} 待验收`,
})))
const labels: Record<AssetGeneration['state'], string> = { quoted: '待确认报价', working: '生成中', awaiting_review: '待确认结果',
  succeeded: '已入库', failed: '失败', canceled: '已取消' }
const progress = (job: AssetGeneration) => job.state === 'working' && job.progress === 'queued' ? '排队中' : labels[job.state]
const inspectedKey = computed(() => inspected.value ? sourceKey(selection(inspected.value)) : '')
const selectedSource = computed(() => details.value[inspectedKey.value])
const selectedLook = computed(() => inspected.value?.states.find(({ selection }) => selection.stateId === states.value[inspected.value!.id]))
const characterJob = computed(() => inspected.value?.analysisJob)
const editableWardrobe = computed(() => inspected.value?.analysisJob?.state === 'succeeded' &&
  (selectedLook.value || !inspected.value.states.length))
const candidateKind = computed(() => candidate.value && jobKind(candidate.value))
const canRegenerate = computed(() => {
  const job = candidate.value
  return !!job && entries.value.some((asset) => canRetry(asset, job))
})
const canSubmit = computed(() => activeQuotes.value.length > 0 && activeQuotes.value.every(({ state }) => state === 'quoted'))

function matches(asset: ProjectSourceAsset, job: AssetGeneration) {
  return job.projectSource?.id === asset.id || !!job.original && [asset.selection, ...asset.states.map(({ selection }) => selection)]
    .some(({ canvasId, sourceId }) => canvasId === job.original?.canvasId && sourceId === job.original.sourceId)
}
function canRetry(asset: ProjectSourceAsset, job: AssetGeneration) {
  if (!matches(asset, job)) return false
  if (asset.kind !== 'person') return true
  if (asset.analysisJob?.state !== 'succeeded') return false
  return job.original?.stateId ? asset.states.some(({ selection }) => selection.stateId === job.original?.stateId) : !asset.states.length
}

async function load() {
  const request = ++revision
  loading.value = true
  error.value = ''
  try {
    const [result, stored] = await Promise.all([
      canvasRequest('controller/canvas/projectSources', { dramaId: props.dramaId }),
      assetRequest('controller/assets/projectJobs', { dramaId: props.dramaId }),
    ])
    if (request !== revision || disposed) return
    updateEntries(result)
    jobs.value = stored
    const requested = stored.find(({ id }) => id === props.initialJobId)
    if (requested) {
      const kind = jobKind(requested)
      if (kind === 'person' || kind === 'scene' || kind === 'prop') filter.value = kind
      if (requested.state === 'awaiting_review' || requested.state === 'succeeded') void preview(requested)
    }
    const pending = stored.filter(({ state, expiresAt }) => state === 'quoted' && Date.parse(expiresAt) > Date.now())
    quoteIds.value = pending.map(({ id }) => id)
    schedule()
  } catch (cause) {
    if (request === revision) error.value = errorMessage(cause)
  } finally {
    if (request === revision) loading.value = false
  }
}

async function readSource(reference: AssetSourceSelection) {
  const key = sourceKey(reference)
  if (details.value[key]) return details.value[key]
  const source = await canvasRequest('controller/canvas/readSource', reference)
  details.value[key] = source
  descriptions.value[key] ??= source.description
  wardrobes.value[key] ??= source.characterSettings?.wardrobe ?? ''
  return source
}

async function inspect(asset: ProjectSourceAsset, state?: string) {
  if (state !== undefined) states.value[asset.id] = state
  inspected.value = asset
  detailError.value = ''
  const reference = selection(asset)
  const key = sourceKey(reference)
  try {
    const source = await readSource(reference)
    if (source.characterSettings) identities.value[asset.id] ??= source.characterSettings.identity
  }
  catch (cause) { if (inspectedKey.value === key) detailError.value = errorMessage(cause) }
}

function updateEntries(result: ProjectSourceAsset[]) {
  entries.value = result
  chosen.value = chosen.value.filter(({ assetId, stateId }) => result.some((asset) => asset.id === assetId &&
    (!stateId || asset.states.some(({ selection }) => selection.stateId === stateId))))
  if (inspected.value) inspected.value = result.find(({ id }) => id === inspected.value?.id)
}

async function refreshAnalysis(assetIds: string[]) {
  const result = await canvasRequest('controller/canvas/projectSources', { dramaId: props.dramaId })
  if (disposed) return
  for (const asset of entries.value.filter(({ id }) => assetIds.includes(id))) {
    for (const reference of [asset.selection, ...asset.states.map(({ selection }) => selection)]) {
      delete details.value[sourceKey(reference)]
    }
  }
  updateEntries(result)
  for (const asset of result) {
    if (!assetIds.includes(asset.id) || asset.analysisJob?.state !== 'succeeded') continue
    delete analysisErrors.value[asset.id]
    if (selectAfterAnalysis.delete(asset.id) && asset.states.length === 1) {
      choose(asset, true, asset.states[0]!.selection.stateId)
    }
  }
  if (inspected.value && assetIds.includes(inspected.value.id)) await inspect(inspected.value)
}

function setAnalysisJob(assetId: string, job: CharacterAnalysisJob) {
  const asset = entries.value.find(({ id }) => id === assetId)
  if (asset) asset.analysisJob = job
}

async function analyze(asset: ProjectSourceAsset, action: 'quote' | 'submit' | 'cancel') {
  if (busy.value || (action !== 'quote' && !asset.analysisJob)) return
  busy.value = true
  delete analysisErrors.value[asset.id]
  try {
    const job = action === 'quote'
      ? await assetRequest('controller/assets/quoteCharacterAnalysis', { dramaId: props.dramaId, roleId: asset.id })
      : await assetRequest('controller/assets/updateCharacterAnalysis', { id: asset.analysisJob!.id, action })
    if (action === 'submit' || job.state === 'succeeded') selectAfterAnalysis.add(asset.id)
    if (job.state === 'succeeded') await refreshAnalysis([asset.id])
    else setAnalysisJob(asset.id, job)
  } catch (cause) { analysisErrors.value[asset.id] = errorMessage(cause) }
  finally { busy.value = false; schedule() }
}

function updateJob(job: AssetGeneration) {
  if (job.replacedCandidate) {
    const index = jobs.value.findIndex(({ id, state }) => id === job.replacedCandidate && state === 'awaiting_review')
    if (index >= 0) jobs.value[index] = { ...jobs.value[index]!, state: 'canceled' }
    if (candidate.value?.id === job.replacedCandidate) candidate.value = undefined
  }
  const index = jobs.value.findIndex(({ id }) => id === job.id)
  if (index < 0) jobs.value.unshift(job)
  else jobs.value[index] = job
}

function schedule() {
  window.clearTimeout(pollTimer)
  if (!disposed && (phase.value === 'results' && (refreshPending || props.automaticRunning) || jobs.value.some(({ state }) => state === 'working') ||
    entries.value.some(({ analysisJob }) => analysisJob?.state === 'working'))) {
    pollTimer = window.setTimeout(() => void poll(), 2200)
  }
}

async function poll() {
  if (busy.value || loading.value) { schedule(); return }
  if ((refreshPending || props.automaticRunning) && phase.value === 'results') {
    refreshPending = false
    try {
      const [sources, stored] = await Promise.all([
        canvasRequest('controller/canvas/projectSources', { dramaId: props.dramaId }),
        assetRequest('controller/assets/projectJobs', { dramaId: props.dramaId }),
      ])
      if (disposed) return
      if (!busy.value && phase.value === 'results') {
        updateEntries(sources)
        jobs.value = stored
      }
    } catch (cause) { if (!disposed) error.value = errorMessage(cause) }
  }
  const pending = jobs.value.filter(({ state }) => state === 'working')
  const analyses = entries.value.filter(({ analysisJob }) => analysisJob?.state === 'working')
  const [updated, analyzed] = await Promise.all([
    Promise.allSettled(pending.map(({ id }) => assetRequest('controller/assets/check', { id }))),
    Promise.allSettled(analyses.map(({ analysisJob }) => assetRequest('controller/assets/updateCharacterAnalysis', { id: analysisJob!.id, action: 'check' }))),
  ])
  if (disposed) return
  for (const [index, result] of updated.entries()) {
    if (result.status === 'fulfilled') updateJob(result.value)
    else updateJob({ ...pending[index]!, error: errorMessage(result.reason) })
  }
  const completed = analyzed.flatMap((result, index) => result.status === 'fulfilled' && result.value.state === 'succeeded' ? [analyses[index]!.id] : [])
  for (const [index, result] of analyzed.entries()) {
    const asset = analyses[index]!
    if (result.status === 'fulfilled') {
      if (result.value.state !== 'succeeded') setAnalysisJob(asset.id, result.value)
    } else if (asset.analysisJob) setAnalysisJob(asset.id, { ...asset.analysisJob, error: errorMessage(result.reason) })
  }
  if (completed.length) {
    try { await refreshAnalysis(completed) }
    catch (cause) {
      for (const id of completed) analysisErrors.value[id] = errorMessage(cause)
    }
  }
  schedule()
}

async function quote() {
  if (busy.value || !chosen.value.length) return
  busy.value = true
  error.value = ''
  const failures: string[] = []
  const ids: string[] = []
  try {
    for (const choice of chosen.value) {
      const asset = entries.value.find(({ id }) => id === choice.assetId)
      if (!asset) continue
      const original = asset.kind === 'person' ? selection(asset, choice.stateId) : selection(asset)
      try {
        const source = await readSource(original)
        const key = sourceKey(original)
        const settings = asset.kind === 'person' ? { identity: identities.value[asset.id] ?? source.characterSettings?.identity ?? '',
          wardrobe: wardrobes.value[key] ?? '' } : undefined
        const job = await assetRequest('controller/assets/quote', { original: { ...original, characterSettings: settings,
          description: settings ? undefined : descriptions.value[key] }, reviewRequired: true, regenerate: retries.value[key] })
        updateJob(job)
        if (job.state === 'quoted') ids.push(job.id)
        else failures.push(`${asset.name}已有生成任务，请查看结果`)
      } catch (cause) { failures.push(`${asset.name} · ${errorMessage(cause)}`) }
    }
    quoteIds.value = ids
    if (ids.length) phase.value = 'quote'
    else if (jobs.value.some(({ state }) => ['working', 'awaiting_review'].includes(state))) phase.value = 'results'
    error.value = failures.join('\n')
  } finally {
    busy.value = false
    schedule()
  }
}

async function applyQuotes(action: 'submit' | 'cancel') {
  if (busy.value) return
  busy.value = true
  error.value = ''
  const selected = activeQuotes.value.filter(({ state }) => state === 'quoted')
  try {
    const outcomes = await Promise.allSettled(selected.map(({ id }) => assetRequest(`controller/assets/${action}`, { id })))
    for (const outcome of outcomes) {
      if (outcome.status === 'fulfilled') updateJob(outcome.value)
    }
    const remaining = selected.filter(({ id }) => jobs.value.some((job) => job.id === id && job.state === 'quoted'))
    quoteIds.value = remaining.map(({ id }) => id)
    error.value = outcomes.flatMap((outcome, index) => outcome.status === 'rejected' ? [`${selected[index]!.name} · ${errorMessage(outcome.reason)}`] : []).join('\n')
    if (!remaining.length) {
      phase.value = action === 'submit' ? 'results' : 'select'
      if (action === 'submit') { chosen.value = []; retries.value = {} }
    }
  } finally {
    busy.value = false
    schedule()
  }
}

async function preview(job: AssetGeneration) {
  candidate.value = job
  previews.value = []
  candidateError.value = ''
  try {
    const images = job.state === 'succeeded' && job.result
      ? (await assetRequest('controller/assets/read', job.result)).views.filter((url) => url !== null)
      : await assetRequest('controller/assets/candidate', { id: job.id })
    if (candidate.value?.id === job.id) previews.value = images
  } catch (cause) { if (candidate.value?.id === job.id) candidateError.value = errorMessage(cause) }
}

async function accept() {
  if (busy.value || !candidate.value || previews.value.length !== 3) return
  busy.value = true
  candidateError.value = ''
  try {
    updateJob(await assetRequest('controller/assets/acceptCandidate', { id: candidate.value.id }))
    candidate.value = undefined
    emit('accepted')
  } catch (cause) { candidateError.value = errorMessage(cause) }
  finally { busy.value = false }
}

async function regenerate(job: AssetGeneration, edit = false) {
  const asset = entries.value.find((item) => canRetry(item, job))
  if (!asset || busy.value) return
  states.value[asset.id] = job.original?.stateId ?? ''
  const key = sourceKey(selection(asset))
  if (job.characterSettings) {
    identities.value[asset.id] = job.characterSettings.identity
    wardrobes.value[key] = job.characterSettings.wardrobe
  } else if (asset.kind !== 'person' && job.description !== undefined) descriptions.value[key] = job.description
  chosen.value = []
  choose(asset, true, job.original?.stateId)
  filter.value = asset.kind
  const previous = ['awaiting_review', 'succeeded'].includes(job.state) ? job.id
    : jobs.value.find(({ id, state }) => id === job.regenerateFrom && ['awaiting_review', 'succeeded'].includes(state))?.id
  retries.value = previous ? { [key]: previous } : {}
  candidate.value = undefined
  phase.value = 'select'
  if (edit) await inspect(asset)
  else await quote()
}

function openGrouping(asset: ProjectSourceAsset) {
  current.value = asset
  target.value = ''
  grouping.value = true
}

async function group(input: { target?: string; scope?: 'project' | 'episode' }) {
  if (!current.value || loading.value) return
  const request = ++revision
  loading.value = true
  error.value = ''
  try {
    const result = await canvasRequest('controller/canvas/groupSources', { dramaId: props.dramaId, id: current.value.id, ...input })
    if (request !== revision) return
    details.value = {}
    updateEntries(result)
    grouping.value = false
  } catch (cause) {
    if (request === revision) error.value = errorMessage(cause)
  } finally {
    if (request === revision) loading.value = false
  }
}

watch(() => props.dramaId, () => { void load() }, { immediate: true })
watch(() => props.automaticRunning, () => {
  refreshPending = phase.value === 'results'
  window.clearTimeout(pollTimer)
  void poll()
})
watch(phase, (next) => { if (next === 'results') { refreshPending = true; schedule() } })
onUnmounted(() => { disposed = true; window.clearTimeout(pollTimer) })
defineExpose({ busy })
</script>

<template>
  <a-spin :spinning="loading" wrapper-class-name="source-assets-loading">
    <section class="source-assets" aria-label="项目素材验收">
      <a-alert v-if="error && !grouping" class="source-message" :message="error" type="warning" show-icon />
      <template v-if="phase === 'select'">
        <div class="source-toolbar">
          <ASegmented v-model:value="filter" size="small" :options="kindOptions" aria-label="项目素材类别" />
          <a-button size="small" :disabled="busy" @click="phase = 'results'">返回验收</a-button>
        </div>
        <div key="selection" class="source-scroll" role="region" aria-label="可选素材列表" tabindex="0">
          <a-empty v-if="!visible.length && !loading" :description="entries.length ? '该类别暂无素材' : '完成剧本反推后，可在这里勾选原片人物、场景或道具'">
            <a-button v-if="error && !entries.length" size="small" @click="load">重新加载</a-button>
          </a-empty>
        <div v-for="asset in visible" :key="asset.id" class="source-row">
            <div>
              <strong v-if="asset.kind === 'person'">{{ asset.name }}</strong>
              <a-checkbox v-else :checked="checked(asset.id)" :disabled="busy" @change="choose(asset, $event.target.checked)">{{ asset.name }}</a-checkbox>
              <a-tag class="source-badge">{{ asset.scope === 'project' ? '全剧' : asset.episodes[0] }}</a-tag>
              <p>{{ asset.episodes.length }} 集<template v-if="asset.kind === 'person'">
                · {{ asset.analysisJob?.state === 'succeeded' ? asset.states.length ? asset.states.length + ' 套装造' : '装造待人工补充' :
                  asset.analysisJob?.state === 'working' ? '正在分析人物与装造' :
                    asset.analysisJob?.state === 'quoted' ? '待确认分析报价' : '待分析人物与装造' }}
              </template><template v-else-if="asset.states.length"> · {{ asset.states.length }} 条状态参考</template></p>
            </div>
            <a-space wrap>
              <a-button v-if="asset.kind === 'person' && !['quoted', 'working', 'succeeded'].includes(asset.analysisJob?.state ?? '')"
                type="primary" size="small" :disabled="busy" @click="analyze(asset, 'quote')">
                {{ asset.analysisJob?.state === 'failed' ? '重新分析' : '分析人物与装造' }}
              </a-button>
              <a-button size="small" type="text" :disabled="busy" @click="inspect(asset, asset.kind === 'person' ? '' : undefined)">
                {{ asset.kind === 'person' ? '人物档案' : '查看与编辑设定' }}
              </a-button>
              <a-button v-if="asset.kind !== 'prop'" size="small" type="text" :disabled="busy" @click="openGrouping(asset)">归属</a-button>
            </a-space>
            <a-alert v-if="analysisErrors[asset.id] || asset.analysisJob?.error" class="source-analysis" type="warning" show-icon
              :message="analysisErrors[asset.id] || asset.analysisJob?.error" />
            <div v-if="asset.analysisJob?.state === 'quoted'" class="source-toolbar source-analysis">
              <strong>人物与装造分析报价 ¥{{ price(asset.analysisJob.amount) }}</strong>
              <a-space wrap>
                <a-button size="small" :disabled="busy" @click="analyze(asset, 'cancel')">取消报价</a-button>
                <a-button size="small" type="primary" :disabled="busy" @click="analyze(asset, 'submit')">确认分析</a-button>
              </a-space>
            </div>
            <ul v-if="asset.kind === 'person' && asset.analysisJob?.state === 'succeeded' && asset.states.length"
              class="source-looks" :aria-label="asset.name + ' · 选择要生成的装造'">
              <li v-for="look in asset.states" :key="look.selection.stateId">
                <a-checkbox :checked="checked(asset.id, look.selection.stateId)" :disabled="busy"
                  @change="choose(asset, $event.target.checked, look.selection.stateId)">{{ look.label }}</a-checkbox>
                <span>{{ look.evidence?.length ?? 0 }} 镜</span>
                <a-button type="link" size="small" :disabled="busy" @click="inspect(asset, look.selection.stateId)">核对装造</a-button>
              </li>
            </ul>
            <a-checkbox v-else-if="asset.kind === 'person' && asset.analysisJob?.state === 'succeeded'"
              :checked="checked(asset.id)" :disabled="busy" @change="choose(asset, $event.target.checked); if ($event.target.checked) inspect(asset, '')">使用手动装造</a-checkbox>
          </div>
        </div>
        <div class="source-toolbar source-footer">
          <span>{{ chosen.length ? `已选 ${chosen.length} 项` : filter === 'person' ? '分析完成后选择要生成的装造' : '选择要生成的素材' }}</span>
          <a-button type="primary" :loading="busy" :disabled="!chosen.length || loading" @click="quote">获取生图报价</a-button>
        </div>
      </template>

      <template v-else-if="phase === 'quote'">
        <div key="quotes" class="source-scroll" role="region" aria-label="素材报价列表" tabindex="0">
          <div v-for="job in activeQuotes" :key="job.id" class="source-row">
            <div><strong>{{ job.name }}</strong><p>报价有效至 {{ new Date(job.expiresAt).toLocaleTimeString('zh-CN') }}</p></div>
            <strong>¥{{ price(job.amount) }}</strong>
          </div>
        </div>
        <div class="source-toolbar source-footer">
          <strong>服务器预计费用 ¥{{ price(activeQuotes.reduce((total, job) => total + job.amount, 0)) }}</strong>
          <a-space wrap>
            <a-button :disabled="busy" @click="applyQuotes('cancel')">返回修改</a-button>
            <a-button type="primary" :loading="busy" :disabled="!canSubmit" @click="applyQuotes('submit')">确认生成 {{ activeQuotes.length }} 项</a-button>
          </a-space>
        </div>
      </template>

      <template v-else>
        <div class="source-toolbar">
          <ASegmented v-model:value="filter" size="small" :options="reviewKinds" aria-label="验收素材类别" />
          <a-button v-if="entries.length && !automaticRunning" type="text" size="small" :disabled="busy" @click="phase = 'select'">补充缺失素材</a-button>
        </div>
        <div key="results" class="source-scroll" role="region" aria-label="素材验收列表" tabindex="0">
          <a-empty v-if="!visibleJobs.length && !loading" :description="automaticRunning ? '首版素材生成后会出现在这里' :
            entries.length ? '此类别暂无生成结果' : '从「剧本反推与角色提取」启动首版素材任务'" />
          <div v-for="job in visibleJobs" :key="job.id" class="source-row">
            <div>
              <strong>{{ job.name }}</strong>
              <a-tag class="source-badge" :color="job.state === 'working' ? 'processing' : job.state === 'failed' ? 'error' : undefined">{{ progress(job) }}</a-tag>
              <p v-if="job.error">{{ job.error }}</p>
            </div>
            <a-space wrap>
              <a-button v-if="job.state === 'awaiting_review'" size="small" type="primary" :disabled="busy" @click="preview(job)">查看与验收</a-button>
              <a-button v-if="job.state === 'succeeded'" size="small" :disabled="busy" @click="preview(job)">查看已入库素材</a-button>
              <a-button v-if="job.state === 'failed' && entries.some((asset) => canRetry(asset, job))" size="small" :disabled="busy"
                @click="regenerate(job)">重新生成</a-button>
              <a-button v-if="job.state === 'quoted'" size="small" :disabled="busy" @click="quoteIds = [job.id]; phase = 'quote'">查看报价</a-button>
            </a-space>
          </div>
        </div>
      </template>
    </section>
  </a-spin>

  <a-drawer :open="!!inspected" :title="inspected?.name" :z-index="1100" width="min(580px, 100%)" @close="inspected = undefined">
    <template v-if="inspected">
      <a-select v-if="inspected.states.length" v-model:value="states[inspected.id]" class="source-select"
        :aria-label="inspected.kind === 'person' ? '选择装造' : '参考状态'"
        :options="[{ value: '', label: inspected.kind === 'person' ? '人物档案' : '基础设定' }, ...inspected.states.map(({ label, episode, selection }) =>
          ({ value: selection.stateId!, label: inspected?.kind === 'person' ? label : episode + ' · ' + label }))]"
        :placeholder="inspected.kind === 'person' ? '人物档案' : '基础设定'" @change="inspect(inspected)" />
      <a-alert v-if="detailError" show-icon type="error" :message="detailError">
        <template #action><a-button size="small" @click="inspect(inspected)">重试</a-button></template>
      </a-alert>
      <a-spin :spinning="!selectedSource && !detailError">
        <template v-if="selectedSource">
          <template v-if="inspected.kind === 'person'">
            <a-descriptions v-if="selectedSource.characterAnalysis" :column="1" size="small">
              <a-descriptions-item v-if="selectedSource.characterAnalysis.role" label="角色小传">{{ selectedSource.characterAnalysis.role }}</a-descriptions-item>
              <a-descriptions-item v-if="selectedSource.characterAnalysis.uncertainties" label="待核对">{{ selectedSource.characterAnalysis.uncertainties }}</a-descriptions-item>
            </a-descriptions>
            <a-form v-if="characterJob?.state === 'succeeded'" layout="vertical">
              <a-form-item label="人物外形 · 所有装造共用">
                <a-textarea v-model:value="identities[inspected.id]" :rows="3" :maxlength="600" />
              </a-form-item>
              <a-form-item v-if="editableWardrobe" :label="selectedLook ? '本套装造 · ' + selectedLook.label : '手动填写装造'">
                <a-textarea v-model:value="wardrobes[inspectedKey]" :rows="4" :maxlength="1000" />
              </a-form-item>
            </a-form>
            <details v-if="selectedLook?.evidence?.length" class="source-reference">
              <summary>装造出处 · {{ selectedLook.evidence.length }} 镜</summary>
              <ol>
                <li v-for="shot in selectedLook.evidence" :key="shot.episode + ':' + shot.startMs + ':' + shot.endMs">
                  {{ shot.episode }} · {{ reverseTimecode(shot.startMs) }}–{{ reverseTimecode(shot.endMs) }}{{ shot.scene ? ' · ' + shot.scene : '' }}
                </li>
              </ol>
            </details>
            <a-space v-if="selectedLook" wrap class="source-reference">
              <AImage v-for="{ url, kind } in selectedSource.originalReferences" :key="url" :src="url" :width="145"
                :alt="kind === 'face' ? '人物人脸参考' : '本套装造原片参考'" />
            </a-space>
            <details class="source-reference" :open="!selectedSource.characterAnalysis">
              <summary>逆推人物资料</summary>
              <AssetAnalysisProfile :asset="selectedSource" />
            </details>
          </template>
          <template v-else>
          <a-space wrap class="source-reference">
            <AImage v-for="{ url } in selectedSource.originalReferences.slice(0, 4)" :key="url" :src="url" :width="110" alt="原片参考" />
          </a-space>
          <a-form layout="vertical">
            <a-form-item label="生成设定">
              <a-textarea v-model:value="descriptions[inspectedKey]" :rows="7" :maxlength="2000" aria-label="生成设定" />
            </a-form-item>
          </a-form>
          </template>
          <a-button type="primary" @click="inspected = undefined">完成编辑</a-button>
        </template>
      </a-spin>
    </template>
  </a-drawer>

  <a-drawer :open="!!candidate" :title="candidate && `生成结果 · ${candidate.name}`" :z-index="1100" width="min(620px, 100%)"
    :closable="!busy" :mask-closable="!busy" :keyboard="!busy" @close="candidate = undefined">
    <template v-if="candidate">
      <p v-if="candidate.description">{{ candidate.description }}</p>
      <a-alert v-if="candidateError" show-icon type="error" :message="candidateError">
        <template #action><a-button size="small" @click="preview(candidate)">重试</a-button></template>
      </a-alert>
      <a-spin :spinning="!previews.length && !candidateError">
        <div class="source-previews">
          <figure v-for="(url, index) in previews" :key="index">
            <AImage :src="url" :alt="candidateKind ? assetKinds[candidateKind].angles[index] : '生成参考图'" />
            <figcaption v-if="candidateKind">{{ assetKinds[candidateKind].angles[index] }}</figcaption>
          </figure>
        </div>
      </a-spin>
      <a-space wrap>
        <a-button :disabled="busy || !canRegenerate" @click="regenerate(candidate, true)">调整设定</a-button>
        <a-button :disabled="busy || !canRegenerate" @click="regenerate(candidate)">重新生成</a-button>
        <a-button v-if="candidate.state === 'awaiting_review'" type="primary" :loading="busy" :disabled="previews.length !== 3" @click="accept">验收并入库</a-button>
      </a-space>
    </template>
  </a-drawer>

  <a-modal v-model:open="grouping" :title="current && `调整归属 · ${current.name}`" :z-index="1100" :footer="null" width="min(540px, 92vw)">
    <a-alert v-if="error" :message="error" type="warning" show-icon />
    <a-space v-if="current?.kind === 'scene' && current.episodes.length === 1" wrap class="source-select">
      <a-button :disabled="loading || current.scope === 'project'" @click="group({ scope: 'project' })">设为全剧场景</a-button>
      <a-button :disabled="loading || current.scope === 'episode'" @click="group({ scope: 'episode' })">限本集使用</a-button>
    </a-space>
    <a-select v-model:value="target" :options="groupOptions" class="source-select" placeholder="选择同一个人物或场景" aria-label="合并到对应资产" />
    <a-button type="primary" :disabled="!target" :loading="loading" @click="group({ target })">合并为同一资产</a-button>
  </a-modal>
</template>

<style scoped lang="scss">
.source-assets-loading,
.source-assets-loading :deep(.ant-spin-container) {
  height: 100%;
}
.source-assets {
  display: flex;
  flex-direction: column;
  gap: var(--sp-2);
  height: 100%;
}
.source-assets > * { flex-shrink: 0; }
.source-assets > .source-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.source-footer {
  border-top: 1px solid var(--line);
  padding-top: var(--sp-3);
}
.source-toolbar, .source-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--sp-2); }
.source-row { padding-block: var(--sp-2); border-bottom: 1px solid var(--line); }
.source-assets h3, .source-row p { margin: 0; }
.source-row p { color: var(--ink-500); }
.source-badge { margin-inline-start: var(--sp-2); }
.source-select { display: flex; width: 100%; margin-block: var(--sp-2); }
.source-message { white-space: pre-line; }
.source-analysis { flex: 0 0 100%; }
.source-reference { margin-block: var(--sp-2); }
.source-looks { flex: 0 0 100%; padding: 0 0 0 var(--sp-3); margin: 0; list-style: none; }
.source-looks li { display: flex; align-items: center; gap: var(--sp-2); }
.source-looks span { color: var(--ink-500); }
.source-previews { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--sp-2); margin-block: var(--sp-4); }
.source-previews figure { margin: 0; }
</style>
