<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { taskProgressColors, type DemoTask } from '../../../demo/tasks'
import RouteButton from '../../../components/RouteButton.vue'
import { RouteName } from '../../../router/names'

const props = defineProps<{ task: DemoTask }>()
const route = useRoute()
const hasError = computed(() => props.task.kind !== 'draft')
const resolved = computed(() => props.task.kind === 'transcode')
</script>

<template>
  <div class="section-space">
    <a-card title="整体进度" class="workbench-panel detail-progress">
      <template #extra><strong class="mono">{{ task.progress }}%</strong></template>
      <a-progress
        :percent="task.progress"
        :stroke-color="taskProgressColors[task.status]"
        status="normal"
        :show-info="false"
        aria-label="整体进度"
        :aria-valuenow="task.progress"
      />
    </a-card>

    <a-card title="分集状态" class="workbench-panel">
      <a-alert
        v-if="hasError"
        show-icon
        :type="resolved ? 'warning' : 'error'"
        :message="resolved ? '第 02 集擦除失败，成片保留原字幕' : '第 02 集擦除失败，等待处理'"
        :description="resolved ? '已跳过该集的新字幕烧录。' : '可重试擦除，或保留原视频并标记该集已跳过去字幕。'"
      />
      <a-descriptions v-else size="small" bordered :column="1">
        <a-descriptions-item label="第 01 集">草稿已生成</a-descriptions-item>
        <a-descriptions-item label="第 02 集">草稿已生成</a-descriptions-item>
      </a-descriptions>
      <a-space v-if="hasError" class="mt-4" wrap>
        <a-button disabled>重试本集</a-button>
        <a-button v-if="!resolved" disabled>保留原视频</a-button>
        <RouteButton :to="{ name: RouteName.feedbackCreate, query: { ...route.query, taskId: task.id } }">
          反馈问题
        </RouteButton>
      </a-space>
    </a-card>
  </div>
</template>

<style scoped lang="scss">
.detail-progress strong {
  font-size: 20px;
}
</style>
