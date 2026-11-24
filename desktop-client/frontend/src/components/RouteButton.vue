<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'

defineOptions({ inheritAttrs: false })

defineProps<{ to: RouteLocationRaw }>()
</script>

<template>
  <RouterLink v-slot="{ href, navigate }" :to="to" custom>
    <a-button v-bind="$attrs" :href="href" @click="navigate">
      <template v-if="$slots.icon" #icon><slot name="icon" /></template>
      <slot />
    </a-button>
  </RouterLink>
</template>
