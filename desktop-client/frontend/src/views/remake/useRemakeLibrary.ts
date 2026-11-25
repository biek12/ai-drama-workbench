import { computed, ref } from 'vue'
import type { LibraryDrama } from '../../../../shared/production'
import { mediaRequest } from '../../api/media'
import { errorMessage } from '../../api/settings'
import { useProductionStore } from '../../stores/production'

export function useRemakeLibrary() {
  const production = useProductionStore()
  const imports = ref<LibraryDrama[]>([])
  const reading = ref(false)
  const readError = ref('')
  const dramas = computed(() => [...new Map([
    ...(production.library?.dramas ?? []), ...imports.value,
  ].map((drama) => [drama.id, drama])).values()])

  async function load(rescan = false) {
    if (reading.value) return
    reading.value = true
    readError.value = ''
    try {
      const [items] = await Promise.all([
        mediaRequest('controller/media/listRemakeImports'),
        rescan || !production.library ? production.readLibrary() : undefined,
      ])
      imports.value = items
    } catch (cause) {
      readError.value = errorMessage(cause)
    } finally {
      reading.value = false
    }
  }

  function accept(drama: LibraryDrama) {
    imports.value = [drama, ...imports.value.filter(({ id }) => id !== drama.id)]
  }

  return { production, imports, dramas, reading, readError, load, accept }
}
