<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import type { AppRouteName } from '../router/names'

const props = defineProps<{
  items: { name: AppRouteName; label: string }[]
}>()

const route = useRoute()
const router = useRouter()

function navigate(key: string | number): void {
  const item = props.items.find((tab) => tab.name === key)
  if (item) void router.push({ name: item.name, params: route.params, query: route.query })
}
</script>

<template>
  <a-tabs :active-key="String(route.name ?? '')" class="section-tabs" @change="navigate">
    <a-tab-pane v-for="item in items" :key="item.name" :tab="item.label" />
  </a-tabs>
</template>

<style scoped lang="scss">
/* 标签栏与下方内容之间一道细分隔线，强化层级 */
.section-tabs {
  :deep(.ant-tabs-nav) {
    margin-bottom: 16px;

    &::before {
      border-bottom-color: var(--line);
    }
  }

  :deep(.ant-tabs-tab) {
    font-weight: 500;
  }

  :deep(.ant-tabs-tab-active .ant-tabs-tab-btn) {
    font-weight: 700;
  }
}

@media (max-height: 640px) {
  .section-tabs :deep(.ant-tabs-nav) {
    margin-bottom: var(--sp-3);
  }
}
</style>
