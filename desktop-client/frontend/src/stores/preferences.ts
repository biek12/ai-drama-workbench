import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { PreferenceSnapshot, Preferences } from '../../../shared/settings'
import { settingsRequest } from '../api/settings'

export const usePreferencesStore = defineStore('preferences', () => {
  const snapshot = ref<PreferenceSnapshot>()

  async function load(): Promise<PreferenceSnapshot> {
    const next = await settingsRequest('controller/settings/get')
    if (!snapshot.value || next.revision >= snapshot.value.revision) snapshot.value = next
    return snapshot.value
  }

  async function save(values: Preferences, expectedRevision: number): Promise<PreferenceSnapshot> {
    const next = await settingsRequest('controller/settings/update', { values, expectedRevision })
    if (!snapshot.value || next.revision >= snapshot.value.revision) snapshot.value = next
    return next
  }

  return { snapshot, load, save }
})
