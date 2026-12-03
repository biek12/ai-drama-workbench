<script setup lang="ts">
import { ref, watch } from 'vue'
import type { CloudIssue } from '../../../../../shared/licensing'
import { issueStateLabels, licenseRequest } from '../../../api/licensing'
import { errorMessage } from '../../../api/settings'
import PageHeading from '../../../components/PageHeading.vue'
import RouteButton from '../../../components/RouteButton.vue'
import { demoIssue } from '../../../demo/feedback'
import { RouteName } from '../../../router/names'
import { useLicenseStore } from '../../../stores/license'
import { usePreviewStore } from '../../../stores/preview'

const auth = useLicenseStore()
const preview = usePreviewStore()
const items = ref<CloudIssue[]>([])
const total = ref(0)
const page = ref(1)
const loading = ref(false)
const error = ref('')
let generation = 0

async function load(): Promise<void> {
  const request = ++generation
  error.value = ''
  items.value = []
  if (preview.active || !auth.authorization) return
  loading.value = true
  try {
    const result = await licenseRequest('controller/issues/list', { page: page.value })
    if (request === generation) {
      items.value = result.items
      total.value = result.total
    }
  } catch (cause) {
    if (request === generation) error.value = errorMessage(cause)
  } finally {
    if (request === generation) loading.value = false
  }
}

watch([() => auth.authorization?.license.license_id, page], load, { immediate: true })
</script>

<template>
  <PageHeading title="帮助与反馈">
    <RouteButton :to="{ name: RouteName.feedbackCreate }" type="primary">提交反馈</RouteButton>
  </PageHeading>

  <a-card title="我的工单" class="workbench-panel">
    <a-alert v-if="error" type="error" show-icon :message="error" />
    <a-list v-if="!preview.active && !error" :data-source="items" :loading="loading" :locale="{ emptyText: '暂无工单' }">
      <template #renderItem="{ item }">
        <a-list-item>
          <a-list-item-meta :description="item.issue_id">
            <template #title>
              <RouterLink :to="{ name: RouteName.feedbackDetail, params: { issueId: item.issue_id } }">{{ item.description.split('\n')[0].slice(0, 80) }}</RouterLink>
            </template>
          </a-list-item-meta>
          <a-tag>{{ issueStateLabels[item.state as CloudIssue['state']] }}</a-tag>
        </a-list-item>
      </template>
    </a-list>
    <a-pagination v-if="!preview.active && !error && total > 20" v-model:current="page" :total="total" :page-size="20" :show-size-changer="false" />
    <a-list v-if="preview.active" :data-source="[demoIssue]">
      <template #renderItem="{ item }">
        <a-list-item>
          <a-list-item-meta :description="item.id">
            <template #title>
              <RouterLink :to="{ name: RouteName.feedbackDetail, params: { issueId: item.id } }">{{ item.subject }}</RouterLink>
            </template>
          </a-list-item-meta>
          <a-tag color="processing">{{ item.status }}</a-tag>
        </a-list-item>
      </template>
    </a-list>
  </a-card>
</template>
