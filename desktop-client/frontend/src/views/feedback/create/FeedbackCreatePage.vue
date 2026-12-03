<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { licenseRequest } from '../../../api/licensing'
import { errorMessage } from '../../../api/settings'
import { usePreviewStore } from '../../../stores/preview'
import PageHeading from '../../../components/PageHeading.vue'
import RouteButton from '../../../components/RouteButton.vue'
import { findDemoTask } from '../../../demo/tasks'
import { RouteName } from '../../../router/names'

const route = useRoute()
const router = useRouter()
const preview = usePreviewStore()
const task = computed(() => findDemoTask(route.query.taskId))
const taskId = computed(() => typeof route.query.taskId === 'string' ? route.query.taskId : undefined)
const description = ref('')
const sending = ref(false)
const error = ref('')
let lastPayload = ''
let requestId = ''

async function submit(): Promise<void> {
  if (preview.active || sending.value || !description.value.trim()) return
  const payload = { description: description.value.trim(), task_id: taskId.value }
  const signature = JSON.stringify(payload)
  if (signature !== lastPayload) {
    lastPayload = signature
    requestId = crypto.randomUUID()
  }
  error.value = ''
  sending.value = true
  try {
    const result = await licenseRequest('controller/issues/create', { ...payload, request_id: requestId })
    await router.replace({ name: RouteName.feedbackDetail, params: { issueId: result.issue_id } })
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <PageHeading title="提交反馈">
    <RouteButton
      v-if="taskId"
      :to="{ name: RouteName.taskProgress, params: { taskId }, query: { kind: route.query.kind, status: route.query.status } }"
    >返回任务</RouteButton>
    <RouteButton v-else :to="{ name: RouteName.feedbackList }">返回工单</RouteButton>
  </PageHeading>

  <a-card class="workbench-panel">
    <a-alert v-if="taskId" class="mb-4" type="info" show-icon :message="'关联任务 · ' + taskId + (task ? ' ' + task.title : '')" />
    <a-alert v-if="error" class="mb-4" type="error" show-icon :message="error" />
    <a-form layout="vertical" class="max-w-2xl" @finish="submit">
      <a-form-item label="问题描述" required>
        <a-textarea v-model:value="description" :rows="5" :maxlength="4000" :disabled="sending" placeholder="简述遇到的问题和复现步骤" />
      </a-form-item>
      <a-form-item v-if="preview.active" label="附件">
        <a-space wrap>
          <a-button disabled>添加截图</a-button>
          <a-button disabled>附加脱敏日志</a-button>
        </a-space>
      </a-form-item>
      <a-button type="primary" html-type="submit" :loading="sending" :disabled="preview.active || !description.trim()">提交</a-button>
    </a-form>
  </a-card>
</template>
