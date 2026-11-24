<script setup lang="ts">
import { useRoute } from 'vue-router'
import RouteButton from '../../../components/RouteButton.vue'
import type { DemoTask } from '../../../demo/tasks'
import { RouteName } from '../../../router/names'

defineProps<{ task: DemoTask }>()
const route = useRoute()
</script>

<template>
  <a-card title="处理结果" class="workbench-panel">
    <a-descriptions bordered size="small" :column="1">
      <a-descriptions-item label="产物">
        {{ task.kind === 'transcode' ? '转码成片' : task.kind === 'erase' ? '去字幕结果' : '剪映草稿' }}
      </a-descriptions-item>
      <a-descriptions-item label="当前状态">{{ task.summary }}</a-descriptions-item>
    </a-descriptions>
    <a-space class="mt-4" wrap>
      <a-button disabled>预览产物</a-button>
      <a-button disabled>打开产物目录</a-button>
      <RouteButton
        v-if="task.kind === 'transcode'"
        :to="{ name: RouteName.draft, query: { ...route.query, fromTask: task.id } }"
        type="primary"
      >
        制作工程图
      </RouteButton>
    </a-space>
  </a-card>
</template>
