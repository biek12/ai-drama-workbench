<script setup lang="ts">
import { ref } from 'vue'
import { ipcApiRoute } from '../../../api/index.js'
import { ipc, ipcMode } from '../../../utils/ipcRenderer.js'

defineOptions({ name: 'ElectronEggIpcExample' })

const pending = ref(false)
const result = ref('')
const errorMessage = ref('')

async function invokeTest(): Promise<void> {
  if (!ipc || pending.value) return

  pending.value = true
  result.value = ''
  errorMessage.value = ''
  try {
    const response = await ipc.invoke(ipcApiRoute.test)
    result.value = String(response)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '调用失败'
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <a-card title="ElectronEgg IPC 示例">
    <a-space direction="vertical" class="w-full">
      <a-alert v-if="ipcMode === 'mock'" type="info" show-icon message="Web Mock 已启用" />
      <a-alert v-else-if="ipcMode === 'unavailable'" type="error" show-icon message="桌面 IPC 未连接，请重启客户端" />
      <a-button type="primary" :disabled="!ipc" :loading="pending" @click="invokeTest">
        {{ ipcMode === 'mock' ? '调用 Mock' : '调用主进程' }}
      </a-button>
      <a-alert v-if="result" type="success" show-icon :message="result" />
      <a-alert v-if="errorMessage" type="error" show-icon :message="errorMessage" />
    </a-space>
  </a-card>
</template>
