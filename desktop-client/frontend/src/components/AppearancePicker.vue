<script setup lang="ts">
import { BgColorsOutlined, CheckOutlined, DownOutlined, LaptopOutlined } from '@ant-design/icons-vue'
import { Popover } from 'ant-design-vue'
import { computed, ref, useId, watch } from 'vue'
import { useAppearanceStore } from '../stores/appearance'
import { themes, type ThemeName, type ThemePreference } from '../styles/theme'

defineProps<{ sidebar?: boolean }>()

const appearance = useAppearanceStore()
const open = ref(false)
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const panelId = useId()
const activeTheme = computed(() => themes[appearance.resolved])
const currentLabel = computed(() => {
  if (appearance.preference === 'system') return '跟随系统'
  return activeTheme.value.label
})
const options = Object.entries(themes).map(([name, { label, scheme, palette }]) => ({
  name: name as ThemeName, label, scheme,
  preview: {
    '--sample-chrome': palette['--chrome'],
    '--sample-paper': palette['--paper'],
    '--sample-surface': palette['--surface'],
    '--sample-line': palette['--line-strong'],
    '--sample-accent': palette['--signal'],
  },
}))
const softglassOrder: ThemeName[] = ['softglass-light', 'softglass-dark', 'softglass-color', 'softglass-wallpaper']
const softglassCardLabels: Record<string, string> = {
  'softglass-light': '浅色',
  'softglass-dark': '深色',
  'softglass-color': '彩色',
  'softglass-wallpaper': '壁纸',
}
// 现有浅/深两组 8 项顺序与逻辑不变；柔光玻璃四档另起一组
const softglassOptions = softglassOrder
  .map((key) => options.find((item) => item.name === key))
  .filter((item): item is (typeof options)[number] => Boolean(item))
  .map((item) => ({ ...item, cardLabel: softglassCardLabels[item.name] ?? item.label }))
const groups = [
  { label: '浅色配色', options: options.filter(({ scheme, name }) => scheme === 'light' && !name.startsWith('softglass')) },
  { label: '深色配色', options: options.filter(({ scheme, name }) => scheme === 'dark' && !name.startsWith('softglass')) },
  { label: '柔光玻璃', options: softglassOptions },
]

watch([open, panel], ([visible, element]) => {
  if (visible) element?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus({ preventScroll: true })
}, { flush: 'post' })

function close() {
  open.value = false
  trigger.value?.focus({ preventScroll: true })
}

function choose(value: ThemePreference) {
  appearance.setPreference(value)
  close()
}
</script>

<template>
  <Popover v-model:open="open" :placement="sidebar ? 'rightBottom' : 'bottomRight'" trigger="click" :arrow="false">
    <template #content>
      <section :id="panelId" ref="panel" class="appearance-panel" role="dialog" :aria-labelledby="panelId + '-title'"
        @keydown.esc.stop.prevent="close">
        <h2 :id="panelId + '-title'">界面主题</h2>
        <button type="button" class="appearance-system" data-theme-choice="system" :aria-pressed="appearance.preference === 'system'"
          @click="choose('system')">
          <LaptopOutlined aria-hidden="true" />
          <span class="appearance-system-label">跟随系统<small>当前{{ appearance.systemDark ? '深色' : '浅色' }}</small></span>
          <CheckOutlined v-if="appearance.preference === 'system'" class="appearance-check" aria-hidden="true" />
        </button>
        <section v-for="group in groups" :key="group.label" class="appearance-group">
          <h3>{{ group.label }}</h3>
          <div class="appearance-grid">
            <button v-for="item in group.options" :key="item.name" type="button" class="appearance-option"
              :data-theme-choice="item.name" :aria-label="item.label" :aria-pressed="appearance.preference === item.name" @click="choose(item.name)">
              <span class="appearance-preview" :style="item.preview" aria-hidden="true"><i></i><b></b></span>
              <span class="appearance-label">
                {{ 'cardLabel' in item ? item.cardLabel : item.label }}
                <CheckOutlined v-if="appearance.preference === item.name" class="appearance-check" aria-hidden="true" />
              </span>
            </button>
          </div>
        </section>
      </section>
    </template>

    <button ref="trigger" type="button" class="appearance-picker" :class="{ 'appearance-picker--sidebar': sidebar }"
      :aria-label="'切换主题，当前' + currentLabel" aria-haspopup="dialog" :aria-expanded="open"
      :aria-controls="open ? panelId : undefined" @keydown.esc.stop.prevent="close">
      <BgColorsOutlined v-if="sidebar" class="appearance-icon" aria-hidden="true" />
      <span v-if="sidebar" class="appearance-title">主题</span>
      <span class="appearance-current">
        <i :style="{ backgroundColor: activeTheme.palette['--primary-fill'] }" aria-hidden="true"></i>
        {{ currentLabel }}
      </span>
      <DownOutlined class="appearance-chevron" aria-hidden="true" />
    </button>
  </Popover>
</template>

<style scoped lang="scss" src="./AppearancePicker.scss"></style>
