<script setup lang="ts">
import { CheckOutlined } from '@ant-design/icons-vue'
import type { ProductionState, TranscodeControl, TranscodePauseState } from '../../../../shared/production'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'

defineProps<{
  state: ProductionState
  pauseState?: TranscodePauseState
  retryable?: boolean
  retryRunId?: string
  busy?: boolean
  retryBlocked?: boolean
  loading?: boolean
}>()
const emit = defineEmits<{ control: [action: TranscodeControl]; retry: [] }>()
</script>

<template>
  <a-button
    v-if="state === 'working'"
    type="link"
    size="small"
    :disabled="busy"
    :loading="loading"
    :title="pauseState ? undefined : '当前分集或处理步骤收尾后暂停'"
    @click="emit('control', pauseState ? 'resume' : 'pause')"
  >{{ pauseState ? '继续' : '暂停' }}</a-button>
  <a-button
    v-else-if="retryable"
    type="link"
    size="small"
    :disabled="busy || retryBlocked"
    :loading="loading"
    :title="retryBlocked ? '请等当前制作任务结束后重试' : '按当前转码设置重新处理失败剧目，生成新版本'"
    @click="emit('retry')"
  >重试</a-button>
  <RouteButton
    v-else-if="retryRunId"
    :to="{ name: RouteName.tasks, query: { kind: 'transcode', run: retryRunId } }"
    type="link"
    size="small"
  >查看重试</RouteButton>
  <a-tag v-else-if="state === 'succeeded'" color="success" title="转码完成" aria-label="转码完成" role="img">
    <CheckOutlined aria-hidden="true" />
  </a-tag>
</template>
