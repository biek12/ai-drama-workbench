<script setup lang="ts">
import { App, Modal as AModal } from 'ant-design-vue'
import { onMounted, ref } from 'vue'
import { errorMessage, settingsRequest } from '../../../api/settings'

const { message } = App.useApp()
const plan = ref<{ id: string; bytes: number }>()
const usedBytes = ref<number>()
const loading = ref(false)
const cleaning = ref(false)
const confirming = ref(false)
const error = ref('')

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function preview(showConfirmation = false): Promise<void> {
  if (loading.value || cleaning.value) return
  loading.value = true
  error.value = ''
  try {
    plan.value = await settingsRequest('controller/settings/previewCleanup')
    usedBytes.value = plan.value.bytes
    confirming.value = showConfirmation
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function clear(): Promise<void> {
  if (!plan.value || cleaning.value) return
  cleaning.value = true
  error.value = ''
  try {
    const result = await settingsRequest('controller/settings/executeCleanup', { id: plan.value.id, confirmed: true })
    usedBytes.value = result.remainingBytes
    message.success('缓存已清理')
  } catch (cause) {
    usedBytes.value = undefined
    error.value = errorMessage(cause)
  } finally {
    confirming.value = false
    plan.value = undefined
    cleaning.value = false
  }
}

onMounted(() => preview())
</script>

<template>
  <div class="section-space">
    <a-alert v-if="error" type="error" show-icon :message="error" />
    <a-card title="存储清理" class="workbench-panel">
      <a-statistic title="客户端网络缓存" :value="usedBytes === undefined ? '—' : formatBytes(usedBytes)" />
      <a-typography-paragraph type="secondary" class="mt-3">
        清理应用下载的网络缓存。任务、恢复文件、设置和成本报表资料会保留。
      </a-typography-paragraph>
      <a-space wrap>
        <a-button :loading="loading" :disabled="cleaning" @click="preview()">刷新用量</a-button>
        <a-button danger :disabled="loading || cleaning || usedBytes === 0" @click="preview(true)">清理缓存</a-button>
      </a-space>
    </a-card>
    <a-modal
      v-model:open="confirming" title="清理客户端网络缓存？" ok-text="确认清理" cancel-text="取消"
      :closable="!cleaning" :keyboard="!cleaning" :mask-closable="false"
      :confirm-loading="cleaning" :ok-button-props="{ danger: true }"
      :cancel-button-props="{ disabled: cleaning }" @ok="clear"
    >
      <p>预计清理 {{ formatBytes(plan?.bytes ?? 0) }} 的网络缓存。</p>
      <p>任务、恢复文件、设置、签章资料和登录会话会保留。</p>
    </a-modal>
  </div>
</template>
