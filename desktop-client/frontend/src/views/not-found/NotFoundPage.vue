<script setup lang="ts">
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
</script>

<template>
  <a-result status="404" title="找不到这个页面">
    <template #extra>
      <RouteButton :to="{ name: RouteName.home }" type="primary">返回首页</RouteButton>
    </template>
  </a-result>
</template>
