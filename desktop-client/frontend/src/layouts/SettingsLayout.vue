<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import PageHeading from '../components/PageHeading.vue'
import SectionTabs from '../components/SectionTabs.vue'
import { RouteName } from '../router/names'
import { ipcMode, isEE } from '../utils/ipcRenderer'

const route = useRoute()
const canDisplaySettings = computed(() => isEE || (ipcMode === 'mock' &&
  (route.name === RouteName.settingsPaths || route.name === RouteName.settingsMaterials || route.name === RouteName.settingsSystem)))

const tabs = [
  { name: RouteName.settingsPaths, label: '转码' },
  { name: RouteName.settingsAi, label: 'AI' },
  { name: RouteName.settingsMaterials, label: '成本报表' },
  { name: RouteName.settingsSystem, label: '系统' },
  { name: RouteName.settingsAbout, label: '关于' },
]
</script>

<template>
  <PageHeading title="设置" />
  <SectionTabs :items="tabs" />
  <a-alert v-if="!canDisplaySettings" message="请在桌面版工作台中使用设置" type="info" show-icon />
  <RouterView v-else v-slot="{ Component }">
    <Transition name="page" mode="out-in">
      <component :is="Component" />
    </Transition>
  </RouterView>
</template>
