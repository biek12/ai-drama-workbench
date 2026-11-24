import { defineStore } from 'pinia'
import { ref } from 'vue'

const storageKey = 'drama-workbench.preview'

export const usePreviewStore = defineStore('preview', () => {
  const active = ref(sessionStorage.getItem(storageKey) === 'active')

  function enter(): void {
    active.value = true
    sessionStorage.setItem(storageKey, 'active')
  }

  function leave(): void {
    active.value = false
    sessionStorage.removeItem(storageKey)
  }

  return { active, enter, leave }
})
