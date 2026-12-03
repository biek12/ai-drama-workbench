import { onUnmounted, ref, watch, type Ref } from 'vue'
import type { AssetGeneration, AssetSourceSelection, OriginalAsset } from '../../../../shared/personal-assets'
import { assetRequest } from '../../api/personal-assets'
import { canvasRequest } from '../../api/storyboard-canvas'
import { errorMessage } from '../../api/settings'

/** Reload the selected source and observe its own generation job while this panel is mounted. */
export function useOriginalAsset(selection: Readonly<Ref<AssetSourceSelection>>) {
  const asset = ref<OriginalAsset>()
  const job = ref<AssetGeneration>()
  const description = ref('')
  const error = ref('')
  const busy = ref(false)
  const loading = ref(true)
  let request = 0
  let timer: number | undefined

  function schedule() {
    window.clearTimeout(timer)
    if (job.value?.state === 'working') timer = window.setTimeout(() => void act('check'), 2200)
  }

  async function load() {
    const version = ++request
    window.clearTimeout(timer)
    asset.value = job.value = undefined
    error.value = ''
    busy.value = false
    loading.value = true
    try {
      const { canvasId, sourceId, stateId } = selection.value
      const source = await canvasRequest('controller/canvas/readSource', { canvasId, sourceId, stateId })
      if (version !== request) return
      asset.value = source
      job.value = source.generation
      description.value = source.kind === 'person' && !source.state && !source.profile?.appearance && !source.originalReferences.length ? '' : source.description
      schedule()
    } catch (cause) {
      if (version === request) error.value = errorMessage(cause)
    } finally {
      if (version === request) loading.value = false
    }
  }

  async function act(action: 'quote' | 'submit' | 'cancel' | 'check') {
    if (busy.value || !asset.value) return
    const version = request
    const previous = job.value
    if (action !== 'quote' && !previous) return
    busy.value = true
    error.value = ''
    try {
      const result = action === 'quote'
        ? await assetRequest('controller/assets/quote', { original: { ...selection.value, description: description.value } })
        : await assetRequest(`controller/assets/${action}`, { id: previous!.id })
      if (version !== request) return
      job.value = result
      if (result.result) asset.value.generated = result.result
      error.value = result.error ?? ''
    } catch (cause) {
      if (version === request) error.value = errorMessage(cause)
    } finally {
      if (version === request) {
        busy.value = false
        schedule()
      }
    }
  }

  watch([() => selection.value.canvasId, () => selection.value.sourceId, () => selection.value.stateId], () => void load(), { immediate: true })
  onUnmounted(() => { ++request; window.clearTimeout(timer) })
  return { asset, job, description, error, busy, loading, act }
}
