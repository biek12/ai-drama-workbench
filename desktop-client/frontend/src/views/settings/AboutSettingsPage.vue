<script setup lang="ts">
import { VideoCameraOutlined } from '@ant-design/icons-vue'
import { onMounted, ref } from 'vue'
import type { UpdateStatus } from '../../../../shared/settings'
import { errorMessage, settingsRequest } from '../../api/settings'

const version = ref('')
const versionError = ref('')
const loading = ref(false)
const error = ref('')
const update = ref<UpdateStatus>()

async function loadVersion(): Promise<void> {
  try {
    version.value = await settingsRequest('controller/app/version')
  } catch (cause) {
    versionError.value = errorMessage(cause)
  }
}

async function check(): Promise<void> {
  if (loading.value) return
  loading.value = true
  error.value = ''
  update.value = undefined
  try {
    update.value = await settingsRequest('controller/app/checkUpdate')
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

onMounted(loadVersion)
</script>

<template>
  <a-card title="关于工作台" class="workbench-panel">
    <div class="section-space">
      <div class="product">
        <VideoCameraOutlined aria-hidden="true" />
        <div>
          <h2>短剧制作工作台</h2>
          <span v-if="version">当前版本 v{{ version }}</span>
          <span v-else role="status">{{ versionError || '正在读取本机版本' }}</span>
        </div>
      </div>
      <div><a-button :loading="loading" @click="check">检查更新</a-button></div>
      <a-alert v-if="error" type="warning" show-icon :message="error" />
      <a-alert
        v-else-if="update"
        show-icon
        :type="update.required && update.available ? 'warning' : 'success'"
        :message="update.available ? `发现${update.required ? '必须安装的' : ''}新版本 v${update.latestVersion}` : '当前已是最新版本'"
      >
        <template v-if="update.available && update.releaseNotes" #description>
          <span class="release-notes">{{ update.releaseNotes }}</span>
        </template>
      </a-alert>
    </div>
  </a-card>
</template>

<style scoped lang="scss">
.product {
  display: flex;
  gap: var(--sp-4);
  align-items: center;
}
.product > .anticon {
  font-size: 30px;
  color: var(--signal);
}
.product h2 {
  margin: 0;
  font-size: 20px;
}
.product span {
  color: var(--ink-500);
}
.release-notes {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
