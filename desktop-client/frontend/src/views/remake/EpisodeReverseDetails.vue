<script setup lang="ts">
import { Segmented as ASegmented } from 'ant-design-vue'
import { computed, onUnmounted, ref, watch } from 'vue'
import { assetKinds, type AssetKind } from '../../../../shared/personal-assets'
import type { CanvasProject } from '../../../../shared/storyboard-canvas'
import { storyboardOriginal, type ReverseAssetReference, type StoryboardWorkflow, type WorkflowSummary } from '../../../../shared/storyboard-workflow'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
import { canvasRequest } from '../../api/storyboard-canvas'
import { materialRequest } from '../../api/materials'
import { errorMessage } from '../../api/settings'
import { ipcMode } from '../../utils/ipcRenderer'
import EpisodeShotCards from './EpisodeShotCards.vue'
import OriginalAssetDetails from './OriginalAssetDetails.vue'

const props = defineProps<{ run: WorkflowSummary; view: 'script' | 'assets'; scriptRevision: number }>()
const emit = defineEmits<{ edit: []; export: [] }>()
const analysis = ref<StoryboardWorkflow>()
const canvas = ref<CanvasProject>()
const loading = ref(false)
const error = ref('')
const preparingClips = ref(false)
const clipError = ref('')
const tab = ref(props.view)
const kind = ref<AssetKind>('person')
const sourceId = ref('')
const sources = computed(() => canvas.value?.assets ?? [])
const kinds = ['person', 'scene', 'prop'] as const
const counts = computed(() => new Map<AssetKind, number>(kinds.map((kind) => [kind, sources.value.filter((item) => item.kind === kind).length])))
const kindOptions = computed(() => kinds.map((entry) => ({
  value: entry,
  label: `${assetKinds[entry].label} ${counts.value.get(entry) || 0}`,
})))
const visible = computed(() => sources.value.filter((asset) => asset.kind === kind.value))
const cards = computed(() => analysis.value?.reverseScript?.cards ?? [])
const needsClips = computed(() => ipcMode === 'electron' && cards.value.some((scene) => scene.shots.some((shot) => !shot.clip)))
const selection = computed(() => ({ dramaId: props.run.dramaId, episode: props.run.episode, outputId: storyboardOriginal }))
const manualProps = computed(() => {
  const byId = new Map(sources.value.map((item) => [item.id, item]))
  const result = new Map<string, ReverseAssetReference[]>()
  for (const shot of canvas.value?.shots ?? []) {
    if (shot.sourcePropIds?.length) result.set(shot.id, shot.sourcePropIds.flatMap((id) => byId.get(id) ?? []))
  }
  return result
})

function selectSource(id: string) {
  const item = sources.value.find((asset) => asset.id === id)
  if (!item) return
  kind.value = item.kind
  sourceId.value = id
  tab.value = 'assets'
}

let clipRequest = 0
async function prepareClips() {
  if (!needsClips.value || preparingClips.value) return
  const request = ++clipRequest
  preparingClips.value = true
  clipError.value = ''
  try {
    const workflow = await materialRequest('controller/materials/readWorkflow', { ...selection.value, prepareReverseClips: true })
    if (request !== clipRequest) return
    analysis.value = workflow ?? undefined
    if (needsClips.value) clipError.value = '本集正在处理，稍后可重试切片'
  } catch (cause) {
    if (request === clipRequest) clipError.value = errorMessage(cause)
  } finally {
    if (request === clipRequest) preparingClips.value = false
  }
}

onUnmounted(() => { clipRequest++ })
watch(() => props.view, (next) => { tab.value = next })
watch([tab, needsClips], ([active, missing]) => { if (active === 'script' && missing && !clipError.value) void prepareClips() })
watch(() => [props.run.dramaId, props.run.episode, props.run.scriptReady, props.scriptRevision] as const, async ([, , ready], _, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  if (!ready) return
  loading.value = true
  error.value = ''
  try {
    const workflow = await materialRequest('controller/materials/readWorkflow', selection.value)
    const board = workflow?.analysisImport && await canvasRequest('controller/canvas/read', { id: workflow.analysisImport.canvasId })
    if (!current) return
    analysis.value = workflow ?? undefined
    canvas.value = board || undefined
    if (!counts.value.get(kind.value)) kind.value = kinds.find((entry) => counts.value.get(entry)) ?? 'person'
  } catch (cause) {
    if (current) error.value = errorMessage(cause)
  } finally {
    if (current) loading.value = false
  }
}, { immediate: true })
</script>

<template>
  <a-spin :spinning="loading">
    <a-alert v-if="error" type="error" show-icon :message="error" />
    <a-tabs v-else-if="analysis" v-model:active-key="tab" size="small">
      <a-tab-pane key="script" tab="原版剧本">
        <a-space wrap class="episode-tools">
          <a-button size="small" @click="emit('edit')">编辑剧本文稿</a-button>
          <RouteButton v-if="canvas" size="small" :to="{ name: RouteName.storyboardCanvas, params: { canvasId: canvas.id } }">打开分镜画布</RouteButton>
          <a-button v-if="analysis.dramaAnalysis" size="small" @click="emit('export')">导出原始资料</a-button>
          <a-spin v-if="preparingClips" size="small" aria-label="正在切片" />
          <a-button v-if="clipError" size="small" @click="prepareClips">重试切片</a-button>
        </a-space>
        <a-alert v-if="clipError" type="warning" show-icon :message="clipError" class="episode-tools" />
        <EpisodeShotCards v-if="cards.length" :scenes="cards" :manual-props="manualProps" @select="selectSource" />
        <a-empty v-else description="本集暂无带时间范围的镜头" />
      </a-tab-pane>
      <a-tab-pane key="assets" tab="原片素材">
        <ASegmented v-model:value="kind" size="small" :options="kindOptions" aria-label="原片类型" @change="sourceId = ''" />
        <a-empty v-if="!visible.length" :description="'本集没有' + assetKinds[kind].label + '资料'" />
        <a-space v-else class="episode-tools" wrap>
          <a-button v-for="asset in visible" :key="asset.id" size="small" :type="asset.id === sourceId ? 'primary' : 'default'"
            @click="selectSource(asset.id)">{{ asset.name }}</a-button>
        </a-space>
        <RouteButton v-if="canvas && kind === 'prop'" type="link" size="small"
          :to="{ name: RouteName.storyboardCanvas, params: { canvasId: canvas.id } }">在画布标记道具</RouteButton>
        <OriginalAssetDetails v-if="canvas && sourceId" :selection="{ canvasId: canvas.id, sourceId }" />
      </a-tab-pane>
    </a-tabs>
  </a-spin>
</template>

<style scoped lang="scss">
.episode-tools {
  display: flex;
  margin-block: var(--sp-2);
}

</style>
