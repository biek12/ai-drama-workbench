<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { AppRouteName } from '../router/names'

const props = defineProps<{
  items: { name: AppRouteName; label: string }[]
}>()

const route = useRoute()
const router = useRouter()
const container = ref<HTMLElement>()
const floating = ref(false)
let scrollArea: HTMLElement | null = null

function updateFloating(): void {
  const top = scrollArea?.scrollTop ?? 0
  if (top > 18) floating.value = true
  else if (top < 6) floating.value = false
}

onMounted(() => {
  scrollArea = container.value?.closest('.page-content') ?? null
  scrollArea?.addEventListener('scroll', updateFloating, { passive: true })
  updateFloating()
})

onUnmounted(() => {
  scrollArea?.removeEventListener('scroll', updateFloating)
})

function navigate(key: string | number): void {
  const item = props.items.find((tab) => tab.name === key)
  if (item) void router.push({ name: item.name, params: route.params, query: route.query })
}
</script>

<template>
  <div ref="container" class="section-tabs-sticky" :class="{ 'is-floating': floating }">
    <a-tabs :active-key="String(route.name ?? '')" class="section-tabs" @change="navigate">
      <a-tab-pane v-for="item in items" :key="item.name" :tab="item.label" />
    </a-tabs>
  </div>
</template>

<style scoped lang="scss">
.section-tabs-sticky {
  position: sticky;
  top: calc(var(--sp-2) - var(--page-content-top-padding, 0px));
  z-index: 4;
  border-radius: var(--radius-lg);
  transition: padding 180ms var(--motion-ease), margin 180ms var(--motion-ease);
}

.section-tabs-sticky.is-floating {
  padding-inline: var(--sp-3);
  margin-bottom: var(--sp-4);
}

.section-tabs-sticky.is-floating::before,
.section-tabs-sticky.is-floating::after {
  content: '';
  position: absolute;
  pointer-events: none;
}

.section-tabs-sticky.is-floating::before {
  z-index: -2;
  inset: -16px -24px -14px;
  backdrop-filter: blur(26px) saturate(160%);
  background: linear-gradient(180deg, var(--paper) 0%, color-mix(in srgb, var(--paper) 90%, transparent) 24%, color-mix(in srgb, var(--paper) 58%, transparent) 55%, transparent 100%);
  mask-image: linear-gradient(180deg, #000 0%, #000 calc(100% - 14px), transparent 100%),
    linear-gradient(90deg, transparent, #000 14px, #000 calc(100% - 14px), transparent);
  mask-composite: intersect;
}

.section-tabs-sticky.is-floating::after {
  z-index: -1;
  inset: 0;
  border-radius: inherit;
  background: linear-gradient(110deg, color-mix(in srgb, var(--surface) 82%, transparent), color-mix(in srgb, var(--surface-alt) 68%, transparent));
  box-shadow: 0 6px 24px rgb(0 0 0 / 12%);
}

:root[data-theme='glow'] .section-tabs-sticky.is-floating::before {
  backdrop-filter: var(--glass-blur-heavy);
}

:root[data-theme='glow'] .section-tabs-sticky.is-floating::after {
  background: var(--glass-floating-fill);
  box-shadow: var(--glass-floating-shadow);
}

:root[data-material='softglass'] .section-tabs-sticky.is-floating::before {
  background: transparent;
  backdrop-filter: var(--glass-blur);
  -webkit-backdrop-filter: var(--glass-blur);
}

:root[data-material='softglass'] .section-tabs-sticky.is-floating::after {
  background: color-mix(in srgb, rgb(var(--tint-r) var(--tint-g) var(--tint-b)) 42%, rgb(24 32 38 / 58%));
  backdrop-filter: var(--glass-blur-heavy);
  -webkit-backdrop-filter: var(--glass-blur-heavy);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 18%), inset 0 0 0 1px rgb(255 255 255 / 10%), 0 12px 32px rgb(0 0 0 / 32%), 0 2px 8px rgb(0 0 0 / 20%);
}

:root[data-material='softglass'][data-scheme='light'] .section-tabs-sticky.is-floating::after {
  background: color-mix(in srgb, rgb(var(--tint-r) var(--tint-g) var(--tint-b)) 22%, rgb(255 255 255 / 72%));
  box-shadow: var(--glass-floating-shadow);
}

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

.section-tabs-sticky.is-floating .section-tabs :deep(.ant-tabs-nav) {
  margin-bottom: 0;

  &::before {
    display: none;
  }
}

@media (max-height: 640px) {
  .section-tabs :deep(.ant-tabs-nav) {
    margin-bottom: var(--sp-3);
  }
}
</style>
