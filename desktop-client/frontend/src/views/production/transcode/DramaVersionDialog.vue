<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { MaterialPoster, OverviewVersion, OverviewVersionKind, OverviewVersions } from '../../../../../shared/materials'
import { materialRequest } from '../../../api/materials'
import { errorMessage } from '../../../api/settings'
import { useProductionStore } from '../../../stores/production'

const props = defineProps<{ drama: { id: string; name: string }; kind: OverviewVersionKind }>()
const emit = defineEmits<{ close: []; applied: [kind: OverviewVersionKind, item: OverviewVersion] }>()
const production = useProductionStore()
const labels = { title: '剧名', synopsis: '简介', poster: '海报' }
const versions = ref<OverviewVersions>()
const selected = ref<string>()
const poster = ref<MaterialPoster | null>()
const busy = ref(true)
const saving = ref(false)
const posterBusy = ref(false)
const error = ref('')
const item = computed(() => versions.value?.items.find(({ id }) => id === selected.value))
const formatDate = (value: string) => new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

onMounted(async () => {
  try {
    const result = await materialRequest('controller/materials/overviewVersions', { dramaId: props.drama.id, kind: props.kind })
    versions.value = result
    selected.value = result.current ?? result.items[0]?.id
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
})

watch(selected, async (versionId, _, onCleanup) => {
  if (props.kind !== 'poster' || !versionId) return
  let stale = false
  onCleanup(() => { stale = true })
  poster.value = undefined
  posterBusy.value = true
  try {
    const value = await materialRequest('controller/materials/previewPoster', { dramaId: props.drama.id, versionId })
    if (!stale) poster.value = value
  } catch {
    if (!stale) poster.value = null
  } finally {
    if (!stale) posterBusy.value = false
  }
})

async function apply() {
  if (!item.value || saving.value) return
  const version = item.value
  saving.value = true
  error.value = ''
  try {
    if (props.kind === 'title') {
      if (!await production.setOutputTitle(props.drama, version.id === 'source' ? '' : version.label, true)) {
        throw new Error(production.error || '剧名保存失败')
      }
    } else {
      await materialRequest('controller/materials/selectOverviewVersion', {
        dramaId: props.drama.id, kind: props.kind, versionId: version.id,
      })
    }
    emit('applied', props.kind, version)
    emit('close')
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <a-modal :title="labels[kind] + '历史'" :open="true" :width="kind === 'title' ? 520 : 720"
    :mask-closable="!saving" :closable="!saving" :keyboard="!saving" @cancel="emit('close')">
    <a-alert v-if="error" type="error" show-icon :message="error" />
    <a-spin v-if="busy" />
    <a-empty v-else-if="!versions?.items.length" :description="'暂无' + labels[kind] + '版本'" />
    <div v-else class="version-layout" :class="{ 'version-layout--title': kind === 'title' }">
      <div class="version-options" :aria-label="labels[kind] + '版本'">
        <button v-for="version in versions.items" :key="version.id" type="button" class="version-option"
          :aria-pressed="selected === version.id" @click="selected = version.id">
          <span>{{ version.label }}</span>
          <small v-if="version.createdAt">{{ formatDate(version.createdAt) }}</small>
          <small v-if="version.id === versions.current" class="version-current">当前使用</small>
        </button>
      </div>
      <div v-if="kind === 'poster'" class="version-preview poster-preview">
        <a-spin v-if="posterBusy" />
        <img v-else-if="poster" :src="poster.image" :alt="poster.source" />
        <a-empty v-else description="海报已移动或不可读取" />
      </div>
      <p v-else-if="kind === 'synopsis'" class="version-preview synopsis-preview">{{ item?.text }}</p>
    </div>
    <template #footer>
      <a-button :disabled="saving" @click="emit('close')">关闭</a-button>
      <a-button type="primary" :loading="saving"
        :disabled="!item || item.id === versions?.current || (kind === 'poster' && !poster)" @click="apply">使用此版本</a-button>
    </template>
  </a-modal>
</template>

<style scoped>
.version-layout { display: grid; grid-template-columns: minmax(145px, 33%) minmax(0, 1fr); gap: var(--sp-4); margin-top: var(--sp-3); }
.version-layout--title { grid-template-columns: minmax(0, 1fr); }
.version-options, .version-preview { max-height: min(52dvh, 420px); overflow: auto; }
.version-options { display: grid; align-content: start; gap: var(--sp-2); padding: 2px; }
.version-option { display: grid; gap: var(--sp-1); padding: var(--sp-2) var(--sp-3); border: 1px solid transparent; border-radius: var(--radius-md); background: var(--surface-alt); color: var(--ink-900); text-align: left; cursor: pointer; overflow-wrap: anywhere; }
.version-option[aria-pressed='true'] { border-color: var(--signal); background: var(--signal-soft); }
.version-option small { color: var(--ink-500); }
.version-option .version-current { color: var(--signal); }
.poster-preview { display: grid; place-items: center; background: var(--surface-alt); border-radius: var(--radius-md); }
.poster-preview img { display: block; max-width: 100%; max-height: min(52dvh, 420px); object-fit: contain; }
.synopsis-preview { padding: var(--sp-3); margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; background: var(--surface-alt); border-radius: var(--radius-md); }
</style>
