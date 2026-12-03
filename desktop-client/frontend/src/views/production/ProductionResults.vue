<script setup lang="ts">
import { computed } from 'vue'
import {
  canRetryTranscode, productionProgress, productionStateColors, productionStateLabels, transcodeOrder, transcodeStateLabel,
  type ProductionDramaResult, type ProductionRun, type ProductionState, type TranscodeControl,
} from '../../../../shared/production'
import PaginatedTableRegion from '../../components/PaginatedTableRegion.vue'
import ProductionEpisodeResults from './ProductionEpisodeResults.vue'
import TranscodeActions from './TranscodeActions.vue'

const props = defineProps<{
  run: ProductionRun
  actionsBusy?: boolean
  retryBlocked?: boolean
  actingDramaId?: string
}>()
const emit = defineEmits<{
  open: [dramaId: string, episode: string]
  controlTranscode: [dramaId: string, action: TranscodeControl]
  retryTranscode: [dramaId: string]
}>()
const isTranscode = computed(() => props.run.kind === 'transcode')
const sortedDramas = computed(() => isTranscode.value ?
  [...props.run.dramas].sort((a, b) => transcodeOrder(a.state, props.run.pauseState) - transcodeOrder(b.state, props.run.pauseState)) :
  props.run.dramas)

const progressColors: Record<ProductionState, string> = {
  waiting: 'var(--line-strong)', working: 'var(--info)', succeeded: 'var(--monitor)',
  failed: 'var(--danger)', partial: 'var(--amber)',
}

function asState(value: unknown): ProductionState {
  return typeof value === 'string' && value in productionStateLabels ? value as ProductionState : 'waiting'
}

function stateColor(value: unknown): string {
  return productionStateColors[asState(value)]
}

function stateLabel(value: unknown): string {
  return productionStateLabels[asState(value)]
}

function progressColor(value: unknown): string {
  return progressColors[asState(value)]
}

function canExpand(drama: ProductionDramaResult): boolean {
  return drama.episodes.length > 0
}
</script>

<template>
  <a-card class="workbench-panel" :class="{ 'transcode-results': isTranscode }" :title="isTranscode ? '转码结果' : '剪映草稿结果'">
    <template #extra>
      <a-tag :color="run.pauseState === 'paused' ? 'default' : productionStateColors[run.state]">
        <span class="status-dot"></span>{{ isTranscode ? transcodeStateLabel(run.state, run.pauseState) : productionStateLabels[run.state] }}
      </a-tag>
    </template>
    <PaginatedTableRegion v-slot="{ records }" class="production-result-list" :items="sortedDramas" :page-sizes="[6, 12, 24]" label="剧目" unit="部">
      <a-table
        class="production-result-table"
        :data-source="records"
        :pagination="false"
        table-layout="fixed"
        :row-expandable="canExpand"
        :default-expand-all-rows="run.dramas.length <= 3"
        row-key="id"
        size="small"
      >
        <a-table-column title="剧目" data-index="name">
          <template #default="{ record }">
            <strong class="production-episode-name" :title="record.name">{{ record.name }}</strong>
            <div v-if="record.stage" class="production-result-stage">{{ record.stage }}</div>
            <div v-if="record.message" class="production-result-note" :title="record.message">{{ record.message }}</div>
          </template>
        </a-table-column>
        <a-table-column title="状态" :width="104">
          <template #default="{ record }">
            <a-tag :color="record.state === 'working' && run.pauseState === 'paused' ? 'default' : stateColor(record.state)">
              <span class="status-dot"></span>{{ isTranscode ? transcodeStateLabel(record.state, run.pauseState) : stateLabel(record.state) }}
            </a-tag>
          </template>
        </a-table-column>
        <a-table-column title="转码进度" :width="176">
          <template #default="{ record }">
            <div class="production-progress">
              <a-progress
                :percent="productionProgress(record)"
                :stroke-color="progressColor(record.state)"
                size="small"
                :show-info="false"
              />
              <span>{{ productionProgress(record) }}%</span>
            </div>
          </template>
        </a-table-column>
        <a-table-column title="分集" :width="78">
          <template #default="{ record }">{{ record.episodes.length }} 集</template>
        </a-table-column>
        <a-table-column title="操作" :width="126">
          <template #default="{ record }">
            <a-space :size="2" wrap>
              <TranscodeActions
                v-if="isTranscode"
                :state="record.state"
                :pause-state="run.pauseState"
                :busy="actionsBusy"
                :retry-blocked="retryBlocked"
                :retryable="canRetryTranscode(record)"
                :retry-run-id="record.retryRunId"
                :loading="actingDramaId === record.id"
                @control="(action) => emit('controlTranscode', record.id, action)"
                @retry="emit('retryTranscode', record.id)"
              />
              <span v-else class="production-result-muted">—</span>
            </a-space>
          </template>
        </a-table-column>
        <template #expandedRowRender="{ record }">
          <ProductionEpisodeResults
            :dramas="[record]"
            :label="`${record.name}的分集`"
            nested
            @open="(id, episode) => emit('open', id, episode)"
          />
        </template>
        <template #emptyText><a-empty description="还没有分集结果" /></template>
      </a-table>
    </PaginatedTableRegion>
  </a-card>
</template>

<style scoped lang="scss">
.transcode-results,
.transcode-results > :deep(.ant-card-body),
.transcode-results .production-result-list {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-height: 0;
}

.transcode-results > :deep(.ant-card-head) { flex-shrink: 0; }

.transcode-results .production-result-list > :deep(.paginated-table-scroll) {
  flex: 1 1 0;
  container-type: size;
}

.production-result-list {
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  overflow: hidden;
}

.production-result-table :deep(.ant-table-thead) {
  position: sticky;
  inset-block-start: 0;
  z-index: 2;
}
.workbench-panel :deep(.production-progress) {
  display: flex;
  align-items: center;
  gap: var(--sp-2);

  .ant-progress {
    flex: 1 1 auto;
    min-width: 0;
    margin: 0;
  }

  span {
    flex: 0 0 34px;
    color: var(--ink-500);
    font-size: 12px;
    text-align: right;
  }
}

.production-result-stage {
  color: var(--info);
  font-size: 12px;
}

.workbench-panel :deep(.production-result-note) {
  display: block;
  color: var(--ink-500);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workbench-panel :deep(.production-result-muted) {
  color: var(--ink-400);
}

.workbench-panel :deep(.production-episode-name) {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.production-result-table :deep(.ant-table-tbody > .ant-table-expanded-row > td.ant-table-cell) {
  padding: var(--sp-2) var(--sp-3) var(--sp-3) 40px;
  background: var(--surface-alt);
}

:root[data-material='softglass'] .production-result-list {
  border-color: var(--line);
  background: rgb(255 255 255 / 2.5%);
}

:root[data-material='softglass'][data-scheme='light'] .production-result-list {
  background: rgb(255 255 255 / 42%);
}

:root[data-material='softglass'] .production-result-table :deep(.ant-table-tbody > .ant-table-expanded-row > td.ant-table-cell) {
  padding: var(--sp-3) var(--sp-4) var(--sp-3) 44px;
  background: rgb(0 0 0 / 12%) !important;
}

:root[data-material='softglass'][data-scheme='light'] .production-result-table :deep(.ant-table-tbody > .ant-table-expanded-row > td.ant-table-cell) {
  background: rgb(20 32 44 / 3%) !important;
}

.workbench-panel :deep(.ant-btn-link) { padding-inline: var(--sp-1); }
</style>
