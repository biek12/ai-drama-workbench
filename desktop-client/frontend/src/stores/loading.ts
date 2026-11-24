import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

export const useLoadingStore = defineStore('loading', () => {
  const pending = ref(0)
  const busy = computed(() => pending.value > 0)

  function begin() {
    pending.value += 1
    let ended = false
    return () => {
      if (ended) return
      ended = true
      pending.value -= 1
    }
  }

  return { busy, begin }
})
