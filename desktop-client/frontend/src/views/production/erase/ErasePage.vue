<script setup lang="ts">
import { computed, ref } from 'vue'
import PreviewWizard from '../../../components/PreviewWizard.vue'
import RouteButton from '../../../components/RouteButton.vue'
import SelectedDramaList from '../SelectedDramaList.vue'
import { RouteName } from '../../../router/names'
import { useProductionStore } from '../../../stores/production'

const production = useProductionStore()
const selected = computed(() => production.operation?.action === 'erase' ? production.operation.dramas : [])
const mode = ref<'hard' | 'soft'>('hard')
const steps = [
  { title: '剧目与字幕类型', summary: '待处理剧目与字幕类型', description: '核对已选剧目，选择字幕处理方式。' },
  { title: '预检与报价', summary: '文件检查与 AI 费用', description: '检查范围、文件、授权以及硬字幕擦除的预估费用。' },
  { title: '确认提交', summary: '复核集号与费用', description: '确认待处理集号和最高费用。提交后可进入任务中心查看进度。' },
]
</script>

<template>
  <PreviewWizard v-if="selected.length" :steps="steps" submit-label="确认并提交">
    <template #footer-start>
      <RouteButton :to="{ name: RouteName.transcode }">返回剧目管理</RouteButton>
    </template>
    <template #step-0>
      <div class="section-space">
        <a-radio-group v-model:value="mode">
          <a-radio-button value="hard">硬字幕擦除</a-radio-button>
          <a-radio-button value="soft">软字幕轨移除</a-radio-button>
        </a-radio-group>
        <span>{{ mode === 'hard' ? '按所选集和区域进行云端擦除。' : '移除所选字幕轨，使用本机处理。' }}</span>
        <SelectedDramaList :dramas="selected" />
      </div>
    </template>
    <template #step-1>
      <a-alert type="info" show-icon message="分集范围、预检与报价待接入" />
    </template>
  </PreviewWizard>
  <a-card v-else>
    <a-empty description="当前没有待去字幕的剧目">
      <RouteButton :to="{ name: RouteName.transcode }" type="primary">返回剧目管理</RouteButton>
    </a-empty>
  </a-card>
</template>
