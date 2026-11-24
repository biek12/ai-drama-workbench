<script setup lang="ts">
import { useAppearanceStore } from '../stores/appearance'
import { themes, type ThemePreference } from '../styles/theme'

const appearance = useAppearanceStore()
const options = [
  ...Object.entries(themes).map(([value, theme]) => ({ value, label: theme.label })),
  { value: 'system', label: '跟随系统' },
]
</script>

<template>
  <a-select
    :value="appearance.preference"
    :options="options"
    aria-label="界面主题"
    title="界面主题"
    class="appearance-picker"
    size="small"
    @update:value="appearance.setPreference($event as ThemePreference)"
  />
</template>

<style scoped>
.appearance-picker { width: 100px; }
</style>
