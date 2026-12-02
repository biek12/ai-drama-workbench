<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { assetKinds, type ProjectSourceAsset } from '../../../../shared/personal-assets'
import { canvasRequest } from '../../api/storyboard-canvas'
import { errorMessage } from '../../api/settings'
import OriginalAssetDetails from './OriginalAssetDetails.vue'

const props = defineProps<{ dramaId: string }>()
const entries = ref<ProjectSourceAsset[]>([])
const loading = ref(false)
const error = ref('')
const filter = ref<ProjectSourceAsset['kind']>('person')
const current = ref<ProjectSourceAsset>()
const stateId = ref('')
const generating = ref(false)
const grouping = ref(false)
const target = ref('')
let revision = 0

const kinds = ['person', 'scene', 'prop'] as const
const visible = computed(() => entries.value.filter(({ kind }) => kind === filter.value))
const states = computed(() => current.value?.states ?? [])
const state = computed(() => states.value.find(({ selection }) => selection.stateId === stateId.value))
const selection = computed(() => state.value?.selection ?? current.value?.selection)
const stateOptions = computed(() => [{ value: '', label: '基础设定' }, ...states.value.map(({ episode, label, selection }) => ({
  value: selection.stateId!, label: `${episode} · ${label}`,
}))])
const groupOptions = computed(() => entries.value.filter(({ id, kind }) => id !== current.value?.id && kind === current.value?.kind)
  .map(({ id, name, episodes }) => ({ value: id, label: `${name} · ${episodes.join('、')}` })))

async function load() {
  const request = ++revision
  loading.value = true
  error.value = ''
  try {
    const result = await canvasRequest('controller/canvas/projectSources', { dramaId: props.dramaId })
    if (request === revision) entries.value = result
  } catch (cause) {
    if (request === revision) error.value = errorMessage(cause)
  } finally {
    if (request === revision) loading.value = false
  }
}

function openGeneration(asset: ProjectSourceAsset) {
  current.value = asset
  stateId.value = ''
  generating.value = true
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
    entries.value = result
    grouping.value = false
  } catch (cause) {
    if (request === revision) error.value = errorMessage(cause)
  } finally {
    if (request === revision) loading.value = false
  }
}

watch(() => props.dramaId, () => { void load() }, { immediate: true })
</script>

<template>
  <section class="source-assets" aria-label="项目资产生成">
    <div class="source-toolbar">
      <h3>项目资产</h3>
      <a-button size="small" :loading="loading" @click="load">刷新</a-button>
    </div>
    <a-alert v-if="error && !grouping" :message="error" type="warning" show-icon />
    <a-radio-group v-model:value="filter" size="small" aria-label="项目资产类别">
      <a-radio-button v-for="kind in kinds" :key="kind" :value="kind">{{ assetKinds[kind].label }} {{ entries.filter((item) => item.kind === kind).length }}</a-radio-button>
    </a-radio-group>
    <a-empty v-if="!visible.length && !loading" :description="'暂无可生成的' + assetKinds[filter].label" :image-style="{ height: '38px' }" />
    <div v-for="asset in visible" :key="asset.id" class="source-row">
      <div>
        <strong>{{ asset.name }}</strong>
        <a-tag class="source-badge">{{ asset.scope === 'project' ? '全剧' : asset.episodes[0] }}</a-tag>
        <p>{{ asset.episodes.length }} 集<template v-if="asset.states.length"> · {{ asset.states.length }} 条状态参考</template></p>
      </div>
      <a-space wrap>
        <a-button v-if="asset.kind !== 'prop'" size="small" @click="openGrouping(asset)">归属</a-button>
        <a-button type="primary" size="small" @click="openGeneration(asset)">生成{{ assetKinds[asset.kind].label }}</a-button>
      </a-space>
    </div>
  </section>

  <a-modal v-model:open="generating" :title="current && `生成${assetKinds[current.kind].label} · ${current.name}`" width="min(660px, 92vw)" :footer="null" destroy-on-close>
    <a-select v-if="states.length" v-model:value="stateId" :options="stateOptions" class="source-select" aria-label="生成所用的参考状态" />
    <OriginalAssetDetails v-if="generating && selection" :selection="selection" production />
  </a-modal>

  <a-modal v-model:open="grouping" :title="current && `调整归属 · ${current.name}`" :footer="null" width="min(540px, 92vw)">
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
.source-assets { display: grid; gap: var(--sp-2); margin-bottom: var(--sp-3); }
.source-toolbar, .source-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--sp-2); }
.source-row { padding-block: var(--sp-2); border-bottom: 1px solid var(--line); }
.source-assets h3, .source-row p { margin: 0; }
.source-row p { color: var(--ink-500); }
.source-badge { margin-inline-start: var(--sp-2); }
.source-select { display: flex; width: 100%; margin-block: var(--sp-2); }
</style>
