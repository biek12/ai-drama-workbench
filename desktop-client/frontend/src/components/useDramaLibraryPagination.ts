import { computed, ref, watch, type Ref } from 'vue'

export const libraryPageSizes = [12, 24, 48].map((value) => ({ value, label: value + ' 部/页' }))

export function useDramaLibraryPagination<T>(items: Ref<T[]>, search: Ref<string>) {
  const page = ref(1)
  const pageSize = ref(12)
  const pageItems = computed(() => {
    const start = (page.value - 1) * pageSize.value
    return items.value.slice(start, start + pageSize.value)
  })

  watch(search, () => { page.value = 1 })
  watch([() => items.value.length, pageSize], ([total, size]) => {
    page.value = Math.min(page.value, Math.max(1, Math.ceil(total / size)))
  })

  return { page, pageSize, pageItems }
}
