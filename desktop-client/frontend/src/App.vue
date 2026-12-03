<script setup lang="ts">
import zhCN from 'ant-design-vue/es/locale/zh_CN'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useAppearanceStore } from './stores/appearance'
import { useLoadingStore } from './stores/loading'
import { useSoftglassTint } from './composables/useSoftglassTint'
import { metrics } from './styles/theme'
import { isEE } from './utils/ipcRenderer.js'
import DesktopTitleBar from './components/DesktopTitleBar.vue'
import { RouteName } from './router/names'

const appearance = useAppearanceStore()
const loading = useLoadingStore()
const route = useRoute()
const activationPage = computed(() => route.name === RouteName.activation)
const standaloneTitlebar = computed(() => isEE && activationPage.value)

// 柔光玻璃自染：内部自行读取 appearance.resolved 与 route，四个触发点全在 composable 内
useSoftglassTint()
</script>

<template>
  <a-config-provider :locale="zhCN" :theme="appearance.antdTheme">
    <a-app>
      <div
        class="app-shell"
        :style="{
          '--standalone-titlebar-height': standaloneTitlebar ? metrics.titleBarHeight + 'px' : '0px',
          '--loading-offset': isEE && !standaloneTitlebar ? 'var(--desktop-header-height)' : 'var(--standalone-titlebar-height)',
        }"
      >
        <DesktopTitleBar v-if="standaloneTitlebar" />
        <Transition name="loading-line">
          <div v-show="loading.busy" class="app-loading" role="progressbar" aria-label="正在加载"><span /></div>
        </Transition>
        <div class="app-shell__body">
          <RouterView v-slot="{ Component, route }">
            <Transition name="workspace-route">
              <div v-if="Component" :key="route.matched[0]?.path" class="app-route">
                <component :is="Component" />
              </div>
            </Transition>
          </RouterView>
        </div>
      </div>
    </a-app>
  </a-config-provider>
</template>

<style scoped lang="scss">
.app-shell {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--paper);
  background-image: var(--shell-light, none);
}

.app-shell__body {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  height: calc(100vh - var(--standalone-titlebar-height));
}

.app-route {
  height: 100%;
}

.workspace-route-enter-active {
  position: relative;
  z-index: 1;
  transition: opacity 240ms var(--motion-ease), transform 240ms var(--motion-ease);
}

.workspace-route-leave-active {
  position: absolute;
  inset: 0;
  pointer-events: none;
  transition: opacity 150ms ease;
}

.workspace-route-enter-from {
  opacity: 0;
  transform: translateY(8px);
}

.workspace-route-leave-to {
  opacity: 0;
}

.app-loading {
  position: absolute;
  inset: var(--loading-offset) 0 auto;
  z-index: 5;
  height: 3px;
  overflow: hidden;
  background: color-mix(in srgb, var(--signal) 15%, transparent);
  pointer-events: none;
}

.app-loading span {
  display: block;
  width: 42%;
  height: 100%;
  border-radius: 999px;
  background: var(--loading-color, var(--signal));
  animation: loading-sweep 1.1s var(--motion-ease) infinite;
}

.loading-line-enter-active {
  transition: opacity 130ms ease 100ms;
}

.loading-line-leave-active {
  transition: opacity 120ms ease;
}

.loading-line-enter-from,
.loading-line-leave-to {
  opacity: 0;
}

@keyframes loading-sweep {
  from { transform: translateX(-100%); }
  to { transform: translateX(240%); }
}

@media (prefers-reduced-motion: reduce) {
  .workspace-route-enter-from { transform: none; }
  .loading-line-enter-active { transition-delay: 0s; }
  .app-loading span { animation-name: none !important; width: 100% !important; opacity: .6; }
}
</style>
