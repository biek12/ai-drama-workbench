<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { assetKinds, type AssetKind } from '../../../../shared/personal-assets'
import { canvasMentionParts, canvasMentionToken, type CanvasProject } from '../../../../shared/storyboard-canvas'
import { storyboardOriginal, type StoryboardWorkflow, type WorkflowSummary } from '../../../../shared/storyboard-workflow'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
import { canvasRequest } from '../../api/storyboard-canvas'
import { materialRequest } from '../../api/materials'
import { errorMessage } from '../../api/settings'
import OriginalAssetDetails from './OriginalAssetDetails.vue'

const props = defineProps<{ run: WorkflowSummary; view: 'script' | 'assets'; scriptRevision: number }>()
const emit = defineEmits<{ edit: []; export: [] }>()
const analysis = ref<StoryboardWorkflow>()
const canvas = ref<CanvasProject>()
const script = ref('')
const loading = ref(false)
const error = ref('')
const tab = ref(props.view)
const kind = ref<AssetKind>('person')
const sourceId = ref('')
const sources = computed(() => canvas.value?.assets ?? [])
const kinds = ['person', 'scene', 'prop'] as const
const counts = computed(() => new Map<AssetKind, number>(kinds.map((kind) => [kind, sources.value.filter((item) => item.kind === kind).length])))
const visible = computed(() => sources.value.filter((asset) => asset.kind === kind.value))
const scriptParts = computed(() => {
  const manual = new Map(canvas.value?.shots.filter((shot) => shot.sourcePropIds?.length).map((shot) => [shot.id, shot.sourcePropIds]))
  const byId = new Map(sources.value.map((item) => [item.id, item]))
  const text = manual.size ? script.value.replace(/^镜头 (\d+) \[[^\r\n]+\]$/gm, (heading, index) => {
    const shot = analysis.value?.shots[Number(index) - 1]
    const tokens = shot ? manual.get(shot.id)?.flatMap((id) => {
      const asset = byId.get(id)
      return asset ? [canvasMentionToken(asset.mention)] : []
    }) : undefined
    return tokens?.length ? heading + '\n' + tokens.join(' ') : heading
  }) : script.value
  return canvasMentionParts(text, sources.value)
})

function selectSource(id: string) {
  const item = sources.value.find((asset) => asset.id === id)
  if (!item) return
  kind.value = item.kind
  sourceId.value = id
  tab.value = 'assets'
}

watch(() => props.view, (next) => { tab.value = next })
watch(() => [props.run.dramaId, props.run.episode, props.run.scriptReady, props.scriptRevision] as const, async ([dramaId, episode, ready], _, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  if (!ready) return
  loading.value = true
  error.value = ''
  try {
    const [workflow, saved] = await Promise.all([
      materialRequest('controller/materials/readWorkflow', { dramaId, episode, outputId: storyboardOriginal }),
      materialRequest('controller/materials/getStoryboardProject', { dramaId }),
    ])
    const board = workflow?.analysisImport && await canvasRequest('controller/canvas/read', { id: workflow.analysisImport.canvasId })
    if (!current) return
    analysis.value = workflow ?? undefined
    script.value = saved.scripts?.[JSON.stringify([storyboardOriginal, episode])] ?? workflow?.script ?? ''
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
          <a-button size="small" @click="emit('edit')">编辑剧本</a-button>
          <RouteButton v-if="canvas" size="small" :to="{ name: RouteName.storyboardCanvas, params: { canvasId: canvas.id } }">打开分镜画布</RouteButton>
          <a-button v-if="analysis.dramaAnalysis" size="small" @click="emit('export')">导出原始资料</a-button>
        </a-space>
        <div class="episode-script"><template v-for="(part, index) in scriptParts" :key="index"><button v-if="part.asset" class="episode-mention" type="button" @click="selectSource(part.asset.id)">{{ part.text }}</button><template v-else>{{ part.text }}</template></template></div>
      </a-tab-pane>
      <a-tab-pane key="assets" tab="原片素材">
        <a-radio-group v-model:value="kind" size="small" aria-label="原片类型" @change="sourceId = ''">
          <a-radio-button v-for="entry in kinds" :key="entry" :value="entry">{{ assetKinds[entry].label }} {{ counts.get(entry) || 0 }}</a-radio-button>
        </a-radio-group>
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

.episode-script {
  overflow: auto;
  max-height: 480px;
  padding: var(--sp-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.65;
}

.episode-mention {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--primary-fill);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
}
</style>
