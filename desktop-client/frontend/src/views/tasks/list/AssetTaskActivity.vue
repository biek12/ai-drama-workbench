<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { assetKinds, type AssetGeneration } from '../../../../../shared/personal-assets'
import type { SourceAssetProgress, SourceAssetTaskItem } from '../../../../../shared/storyboard-workflow'
import RouteButton from '../../../components/RouteButton.vue'
import { RouteName } from '../../../router/names'

const props = defineProps<{ progress?: SourceAssetProgress; job?: AssetGeneration; relatedJobs: AssetGeneration[]; waiting?: boolean }>()
const route = useRoute()
type ItemState = SourceAssetTaskItem['state']
type Row = Omit<SourceAssetTaskItem, 'kind'> & { category: string }
const stateLabels: Record<ItemState, string> = { pending: '待处理', processing: '处理中', done: '已完成', failed: '失败' }
const stateColors: Record<ItemState, string> = { pending: 'default', processing: 'processing', done: 'success', failed: 'error' }
const columns = [{ title: '素材', key: 'name' }, { title: '类型', dataIndex: 'category' }, { title: '状态', key: 'state' },
  { title: '处理结果 / 当前环节', dataIndex: 'detail' }, { title: '操作', key: 'action', align: 'right' as const }]
const filter = ref<ItemState | 'all'>('all')
const fromJob = (job: AssetGeneration): Row => ({
  id: job.id, jobId: job.id, name: job.name, category: job.kind ? assetKinds[job.kind].label : '素材',
  state: job.state === 'failed' || job.state === 'canceled' ? 'failed' : job.state === 'working' ? 'processing' : job.state === 'quoted' ? 'pending' : 'done',
  detail: job.error || (job.state === 'awaiting_review' ? '图片已生成，待验收' : job.state === 'succeeded' ? '图片已入库'
    : job.state === 'working' ? job.progress === 'queued' ? '生图排队中' : '云端正在生图' : undefined),
})
const rows = computed<Row[]>(() => {
  if (props.job) return [fromJob(props.job)]
  if (!props.progress?.items) return props.relatedJobs.map(fromJob)
  const items = props.progress.items
  const children = new Map<string, SourceAssetTaskItem[]>()
  for (const item of items) {
    if (!item.parentId) continue
    const siblings = children.get(item.parentId) ?? []
    siblings.push(item)
    children.set(item.parentId, siblings)
  }
  return items.filter(({ parentId }) => !parentId).flatMap((item) => [item, ...(children.get(item.id) ?? [])])
    .map((item) => ({ ...item, category: item.parentId ? '装造' : assetKinds[item.kind].label }))
})
const filters = computed(() => [
  { value: 'all', label: `全部 ${rows.value.length}` },
  ...Object.entries(stateLabels).map(([value, label]) => ({ value, label: `${label} ${rows.value.filter((row) => row.state === value).length}` })),
])
const visible = computed(() => filter.value === 'all' ? rows.value : rows.value.filter(({ state }) => state === filter.value))
const logs = computed(() => (props.job?.logs ?? props.progress?.logs ?? []).slice().reverse())
const empty = computed(() => {
  if (props.waiting) return '等待剧本反推完成后提取素材清单'
  if (!props.progress?.items && !props.job) return '暂无已记录的逐项清单'
  if (!props.progress?.items?.length && props.progress?.phase === 'catalog' && props.progress.total === undefined) return '正在整理本集素材清单'
  return '没有符合当前状态的素材'
})
</script>

<template>
  <a-card class="workbench-panel asset-activity" :title="!job && !progress?.items && relatedJobs.length ? '本集关联的已有生图记录' : '素材处理清单'">
    <a-segmented v-if="!job && rows.length" v-model:value="filter" :options="filters" aria-label="筛选素材处理状态" class="asset-activity-filter" />
    <a-table :columns="columns" :data-source="visible" row-key="id" :pagination="visible.length > 12 ? { pageSize: 12, size: 'small' } : false" size="small">
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'name'">
          <span :class="{ 'asset-activity-look': record.parentId }">{{ record.name }}</span>
        </template>
        <a-tag v-else-if="column.key === 'state'" :color="stateColors[record.state as ItemState]">{{ stateLabels[record.state as ItemState] }}</a-tag>
        <RouteButton v-else-if="column.key === 'action' && !job && record.jobId" size="small" type="link"
          :to="{ name: RouteName.tasks, query: { ...route.query, task: 'image:' + record.jobId } }">单项详情</RouteButton>
      </template>
      <template #emptyText><a-empty :description="empty" /></template>
    </a-table>
  </a-card>

  <a-card class="workbench-panel asset-activity" title="处理日志">
    <a-list v-if="logs.length" :data-source="logs" :pagination="logs.length > 12 ? { pageSize: 12, size: 'small' } : false" size="small">
      <template #renderItem="{ item }">
        <a-list-item>
          <div class="asset-log-line">
            <time :datetime="item.at" class="mono">{{ new Date(item.at).toLocaleString('zh-CN') }}</time>
            <span><a-tag v-if="item.error" color="error">异常</a-tag>{{ [item.item, item.message].filter(Boolean).join(' · ') }}</span>
          </div>
        </a-list-item>
      </template>
    </a-list>
    <a-empty v-else description="暂无已记录的处理日志" />
  </a-card>
</template>

<style scoped>
.asset-activity { margin-top: var(--sp-3); }
.asset-activity-filter { margin-bottom: var(--sp-3); max-width: 100%; overflow-x: auto; }
.asset-activity-look { padding-inline-start: var(--sp-3); }
.asset-log-line { display: grid; grid-template-columns: max-content 1fr; gap: var(--sp-3); white-space: pre-line; overflow-wrap: anywhere; }
.asset-log-line time { color: var(--ink-500); }
</style>
