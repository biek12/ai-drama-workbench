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
const currentLabel = computed(() => appearance.preference === 'system' ? '跟随系统' : activeTheme.value.label)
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
const groups = [
  { label: '浅色配色', options: options.filter(({ scheme }) => scheme === 'light') },
  { label: '深色配色', options: options.filter(({ scheme }) => scheme === 'dark') },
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
          <span>跟随系统</span>
          <CheckOutlined v-if="appearance.preference === 'system'" class="appearance-check" aria-hidden="true" />
        </button>
        <section v-for="group in groups" :key="group.label" class="appearance-group">
          <h3>{{ group.label }}</h3>
          <div class="appearance-grid">
            <button v-for="item in group.options" :key="item.name" type="button" class="appearance-option"
              :data-theme-choice="item.name" :aria-pressed="appearance.preference === item.name" @click="choose(item.name)">
              <span class="appearance-preview" :style="item.preview" aria-hidden="true"><i></i><b></b></span>
              <span class="appearance-label">
                {{ item.label }}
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

<style scoped>
.appearance-picker {
  display: inline-flex;
  align-items: center;
  gap: var(--sp-2);
  min-height: 28px;
  padding-inline: var(--sp-2);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-md);
  background: var(--surface);
  color: var(--ink-900);
  font-size: 13px;
  cursor: pointer;
  white-space: nowrap;
}
.appearance-picker:hover, .appearance-picker[aria-expanded=true] { border-color: var(--signal); }
.appearance-picker--sidebar {
  width: 100%;
  min-height: 40px;
  padding-inline: var(--sp-3);
  border-color: transparent;
  background: transparent;
  color: var(--chrome-muted);
  font-size: 14px;
}
.appearance-picker--sidebar:hover, .appearance-picker--sidebar[aria-expanded=true] {
  border-color: transparent;
  background: var(--chrome-hover);
  color: var(--chrome-text);
}
.appearance-picker--sidebar:focus-visible { outline-color: var(--chrome-accent); outline-offset: -2px; }
.appearance-title { margin-inline-end: auto; }
.appearance-icon { font-size: 16px; margin-inline-end: var(--sp-1); }
.appearance-current { display: inline-flex; align-items: center; gap: var(--sp-1); font-size: 12px; }
.appearance-current i { width: 9px; height: 9px; border: 1px solid color-mix(in srgb, currentColor 32%, transparent); border-radius: 50%; }
.appearance-chevron { font-size: 10px; }
.appearance-panel { width: min(360px, calc(100vw - 46px)); padding: var(--sp-1); color: var(--ink-900); }
.appearance-panel h2 { margin: 0 0 var(--sp-3); font-size: 16px; line-height: 1.3; }
.appearance-group { margin-top: var(--sp-3); }
.appearance-group h3 { margin: 0 0 var(--sp-2); color: var(--ink-500); font-size: 12px; font-weight: 600; }
.appearance-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: var(--sp-2); }
.appearance-system, .appearance-option {
  min-width: 0;
  padding: var(--sp-1);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  color: var(--ink-900);
  cursor: pointer;
}
.appearance-system { display: flex; align-items: center; gap: var(--sp-2); width: 100%; padding: var(--sp-2); text-align: left; font-size: 13px; }
.appearance-system .appearance-check { margin-inline-start: auto; }
.appearance-option { display: grid; gap: var(--sp-1); font-size: 12px; text-align: left; }
.appearance-system:hover, .appearance-option:hover { border-color: var(--signal); }
.appearance-system[aria-pressed=true], .appearance-option[aria-pressed=true] { border-color: var(--signal); background: var(--signal-soft); }
.appearance-check { color: var(--signal); }
.appearance-label { display: flex; align-items: center; justify-content: space-between; gap: 2px; white-space: nowrap; }
.appearance-preview {
  pointer-events: none;
  display: grid;
  grid-template-columns: 25% 1fr;
  grid-template-rows: 24% 1fr;
  gap: 1px;
  aspect-ratio: 1.65;
  overflow: hidden;
  border: 1px solid var(--sample-line);
  border-radius: var(--radius-sm);
  background: var(--sample-paper);
}
.appearance-preview::before { content: ''; grid-row: 1 / -1; background: var(--sample-chrome); }
.appearance-preview i { background: var(--sample-surface); border-bottom: 1px solid var(--sample-line); }
.appearance-preview i::before { content: ''; display: block; width: 35%; height: 2px; margin: 2px 0 0 3px; background: var(--sample-accent); border-radius: 2px; }
.appearance-preview b { margin: 3px; border: 1px solid var(--sample-line); border-radius: 2px; background: var(--sample-surface); }
.appearance-option[data-theme-choice='glow'] .appearance-preview b { background: linear-gradient(135deg, #ffddd8, #efe4fb 55%, #d5e5ff); }
@media (max-width: 370px) { .appearance-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
</style>
