<script setup lang="ts">
import { App } from 'ant-design-vue'
import { onMounted, ref } from 'vue'
import { errorMessage, settingsRequest } from '../../api/settings'
import { formatAIBalance } from '../../api/licensing'

const { message } = App.useApp()
const balance = ref<number>()
const loading = ref(false)
const opening = ref(false)
const error = ref('')

async function refresh(): Promise<void> {
  if (loading.value) return
  loading.value = true
  error.value = ''
  balance.value = undefined
  try {
    balance.value = (await settingsRequest('controller/settings/aiBalance')).available
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function recharge(): Promise<void> {
  if (opening.value) return
  opening.value = true
  try {
    await settingsRequest('controller/settings/openRecharge')
  } catch (cause) {
    message.error(errorMessage(cause))
  } finally {
    opening.value = false
  }
}

onMounted(refresh)
</script>

<template>
  <a-card title="AI 余额" class="workbench-panel">
    <div class="section-space">
      <a-statistic title="可用余额" :value="balance === undefined ? '—' : formatAIBalance(balance)" />
      <a-alert v-if="error" type="warning" show-icon :message="error" />
      <a-space wrap>
        <a-button :loading="loading" @click="refresh">刷新余额</a-button>
        <a-button type="primary" :loading="opening" @click="recharge">充值</a-button>
      </a-space>
    </div>
  </a-card>
</template>
