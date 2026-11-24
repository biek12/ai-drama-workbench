<script setup lang="ts">
import type { DemoTask } from '../../../demo/tasks'

defineProps<{ task: DemoTask }>()
const materials = [
  { title: '简介', status: '待审阅', action: '编辑简介' },
  { title: '海报', status: '可用', action: '预览海报' },
  { title: '分镜分析', status: '可用', action: '查看分镜' },
  { title: '成本报表', status: '待填写', action: '填写报表' },
]
</script>

<template>
  <a-card v-if="task.kind === 'transcode'" title="制作材料">
    <a-list :data-source="materials">
      <template #renderItem="{ item }">
        <a-list-item>
          <a-space>{{ item.title }}<a-tag>{{ item.status }}</a-tag></a-space>
          <template #actions><a-button type="link" disabled>{{ item.action }}</a-button></template>
        </a-list-item>
      </template>
    </a-list>
  </a-card>
  <a-empty v-else description="该任务没有制作材料" />
</template>
