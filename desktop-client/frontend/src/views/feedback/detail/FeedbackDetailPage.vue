<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import PageHeading from '../../../components/PageHeading.vue'
import RouteButton from '../../../components/RouteButton.vue'
import { demoIssue } from '../../../demo/feedback'
import { RouteName } from '../../../router/names'
import type { CloudIssueDetails } from '../../../../../shared/licensing'
import { displayDate, issueStateLabels, licenseRequest } from '../../../api/licensing'
import { errorMessage } from '../../../api/settings'
import { usePreviewStore } from '../../../stores/preview'

const route = useRoute()
const preview = usePreviewStore()
const issue = computed(() => route.params.issueId === demoIssue.id ? demoIssue : undefined)
const record = ref<CloudIssueDetails>()
const loading = ref(false)
const error = ref('')
const sending = ref(false)
const sendError = ref('')
const text = ref('')
let lastPayload = ''
let requestId = ''
let generation = 0

async function load(): Promise<void> {
  const current = ++generation
  if (preview.active || typeof route.params.issueId !== 'string') return
  loading.value = true
  error.value = ''
  try {
    const result = await licenseRequest('controller/issues/get', { issue_id: route.params.issueId })
    if (current === generation) record.value = result
  } catch (cause) {
    if (current === generation) error.value = errorMessage(cause)
  } finally {
    if (current === generation) loading.value = false
  }
}

watch(() => route.params.issueId, () => {
  record.value = undefined
  text.value = ''
  sendError.value = ''
  void load()
}, { immediate: true })

async function submit(): Promise<void> {
  const item = record.value
  if (!item || sending.value || !text.value.trim()) return
  const payload = { issue_id: item.issue_id, body: text.value.trim(), reopen: item.state === 'closed', expected_revision: item.revision }
  const signature = JSON.stringify(payload)
  if (signature !== lastPayload) {
    lastPayload = signature
    requestId = crypto.randomUUID()
  }
  sending.value = true
  sendError.value = ''
  try {
    await licenseRequest('controller/issues/message', { ...payload, request_id: requestId })
    if (route.params.issueId === item.issue_id) {
      text.value = ''
      await load()
    }
  } catch (cause) {
    if (route.params.issueId === item.issue_id) sendError.value = errorMessage(cause)
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <PageHeading title="工单详情">
    <RouteButton :to="{ name: RouteName.feedbackList }">返回工单</RouteButton>
  </PageHeading>
  <a-card v-if="!preview.active" :loading="loading" title="处理记录" class="workbench-panel">
    <template #extra><a-button @click="load">刷新</a-button></template>
    <a-alert v-if="error" type="error" show-icon :message="error" />
    <template v-else-if="record">
      <a-descriptions bordered size="small" :column="1">
        <a-descriptions-item label="工单编号">{{ record.issue_id }}</a-descriptions-item>
        <a-descriptions-item label="状态">{{ issueStateLabels[record.state] }}</a-descriptions-item>
        <a-descriptions-item label="描述"><span class="issue-message">{{ record.description }}</span></a-descriptions-item>
      </a-descriptions>
      <a-list :data-source="record.messages" :locale="{ emptyText: '暂无回复' }">
        <template #renderItem="{ item }">
          <a-list-item>
            <a-list-item-meta :title="item.author === 'support' ? '客服' : '我的补充'" :description="displayDate(item.created_at)" />
            <div class="issue-message">{{ item.body }}</div>
          </a-list-item>
        </template>
      </a-list>
      <a-alert v-if="sendError" type="error" show-icon :message="sendError" class="mb-3" />
      <a-textarea v-model:value="text" :rows="3" :maxlength="4000" :disabled="sending" placeholder="补充问题信息" />
      <a-button class="mt-3" type="primary" :disabled="!text.trim()" :loading="sending" @click="submit">{{ record.state === 'closed' ? '重开工单' : '提交补充' }}</a-button>
    </template>
  </a-card>
  <a-result v-else-if="!issue" status="404" title="找不到该工单" />
  <a-card v-else :title="issue.subject" class="workbench-panel">
    <a-descriptions size="small" bordered :column="1">
      <a-descriptions-item label="工单编号">{{ issue.id }}</a-descriptions-item>
      <a-descriptions-item label="处理状态"><a-tag color="processing">{{ issue.status }}</a-tag></a-descriptions-item>
      <a-descriptions-item label="关联任务">
        <RouterLink :to="{ name: RouteName.taskProgress, params: { taskId: issue.taskId } }">{{ issue.taskId }}</RouterLink>
      </a-descriptions-item>
      <a-descriptions-item label="问题描述">{{ issue.description }}</a-descriptions-item>
    </a-descriptions>
    <a-divider orientation="left">处理记录</a-divider>
    <a-empty description="暂无回复" />
    <a-button disabled>补充信息</a-button>
  </a-card>
</template>

<style scoped lang="scss">
.issue-message {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
