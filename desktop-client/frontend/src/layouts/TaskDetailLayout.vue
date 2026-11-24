<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import PageHeading from '../components/PageHeading.vue'
import RouteButton from '../components/RouteButton.vue'
import SectionTabs from '../components/SectionTabs.vue'
import { findDemoTask, taskStatusColors } from '../demo/tasks'
import { RouteName } from '../router/names'

const route = useRoute()
const task = computed(() => findDemoTask(route.params.taskId))
const tabs = computed(() => [
  { name: RouteName.taskProgress, label: '进度与分集' },
  { name: RouteName.taskOutput, label: '处理结果' },
  ...(task.value?.kind === 'transcode' ? [{ name: RouteName.taskMaterials, label: '制作材料' }] : []),
])
const listLocation = computed(() => ({
  name: RouteName.tasks,
  query: { kind: route.query.kind, status: route.query.status },
}))
</script>

<template>
  <a-result v-if="!task" status="404" title="找不到该任务">
    <template #extra>
      <RouteButton :to="listLocation" type="primary">返回任务列表</RouteButton>
    </template>
  </a-result>
  <template v-else>
    <PageHeading :title="task.title" :description="task.summary">
      <a-space>
        <a-tag :color="taskStatusColors[task.status]"><span class="status-dot"></span>{{ task.status }}</a-tag>
        <RouteButton :to="listLocation">返回任务列表</RouteButton>
      </a-space>
    </PageHeading>
    <SectionTabs :items="tabs" />
    <RouterView v-slot="{ Component }">
      <Transition name="page" mode="out-in">
        <component :is="Component" :task="task" />
      </Transition>
    </RouterView>
  </template>
</template>
