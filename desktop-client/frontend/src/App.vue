<script setup lang="ts">
import zhCN from 'ant-design-vue/es/locale/zh_CN'
import { useAppearanceStore } from './stores/appearance'
import { metrics } from './styles/theme'
import { isEE } from './utils/ipcRenderer.js'
import DesktopTitleBar from './components/DesktopTitleBar.vue'

const appearance = useAppearanceStore()
</script>

<template>
  <a-config-provider :locale="zhCN" :theme="appearance.antdTheme">
    <a-app>
      <div
        class="app-shell"
        :style="{ '--titlebar-height': isEE ? metrics.titleBarHeight + 'px' : '0px' }"
        :class="{ 'app-shell--desktop': isEE }"
      >
        <DesktopTitleBar v-if="isEE" />
        <div class="app-shell__body">
          <RouterView />
        </div>
      </div>
    </a-app>
  </a-config-provider>
</template>

<style scoped lang="scss">
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
}

.app-shell__body {
  flex: 1 1 auto;
  min-height: 0;
  height: calc(100vh - var(--titlebar-height));
}
</style>
