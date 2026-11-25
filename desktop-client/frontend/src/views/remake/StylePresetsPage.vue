<script setup lang="ts">
import { storyboardStyles } from '../../../../shared/storyboard-workflow'
import PageHeading from '../../components/PageHeading.vue'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
</script>

<template>
  <PageHeading title="风格预设库" description="查看分镜生成可选的内置画面风格。">
    <RouteButton :to="{ name: RouteName.storyboardEntry }">进入分镜画布创作台</RouteButton>
  </PageHeading>
  <div class="preset-grid">
    <a-card v-for="(preset, key) in storyboardStyles" :key="key" class="workbench-panel" :title="preset.label">
      {{ preset.prompt }}
    </a-card>
  </div>
</template>

<style scoped>
.preset-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr)); gap: var(--sp-4); }
</style>
