<script setup lang="ts">
import { computed } from 'vue'
import {
  canRetryTranscode, productionProgress, productionStateColors, productionStateLabels, transcodeOrder, transcodeStateLabel,
  type ProductionDramaResult, type ProductionEpisodeResult, type ProductionRun, type ProductionState, type TranscodeControl,
} from '../../../../shared/production'
import PaginatedTableRegion from '../../components/PaginatedTableRegion.vue'
import TranscodeActions from './TranscodeActions.vue'

const props = defineProps<{
  run: ProductionRun
  locked?: boolean
  allowDraft?: boolean
  actionsBusy?: boolean
  retryBlocked?: boolean
  actingDramaId?: string
}>()
const emit = defineEmits<{
  open: [dramaId: string, episode: string]
  draft: [dramaId: string]
  retry: [dramaId: string, episode: string]
  controlTranscode: [dramaId: string, action: TranscodeControl]
  retryTranscode: [dramaId: string]
}>()
const isTranscode = computed(() => props.run.kind === 'transcode')
const sortedDramas = computed(() => isTranscode.value ?
  [...props.run.dramas].sort((a, b) => transcodeOrder(a.state, props.run.pauseState) - transcodeOrder(b.state, props.run.pauseState)) :
  props.run.dramas)

const progressColors: Record<ProductionEpisodeResult['state'], string> = {
  waiting: '#d9d9d9', working: '#1677ff', succeeded: '#52c41a', failed: '#ff4d4f',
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
  const state = asState(value)
  return state === 'partial' ? '#faad14' : progressColors[state as ProductionEpisodeResult['state']] ?? '#d9d9d9'
}

function hasOutput(drama: unknown): boolean {
  if (!drama || typeof drama !== 'object') return false
  const episodes = (drama as { episodes?: unknown }).episodes
  return Array.isArray(episodes) && episodes.some((episode) => Boolean((episode as { output?: unknown })?.output))
}
function canExpand(drama: ProductionDramaResult): boolean {
  return drama.episodes.length > 0
}

function episodeProgress(episode: ProductionEpisodeResult): number {
  return episode.state === 'succeeded' ? 100 : episode.state === 'working' ? 60 : 0
}
</script>

<template>
  <a-card class="workbench-panel" :class="{ 'transcode-results': isTranscode }" :title="isTranscode ? '转码结果' : '剪映草稿结果'">
    <template #extra>
      <a-tag :color="run.pauseState === 'paused' ? 'default' : productionStateColors[run.state]">
        {{ isTranscode ? transcodeStateLabel(run.state, run.pauseState) : productionStateLabels[run.state] }}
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
              {{ isTranscode ? transcodeStateLabel(record.state, run.pauseState) : stateLabel(record.state) }}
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
              <a-button
                v-if="allowDraft && ['succeeded', 'partial'].includes(String(record.state)) && hasOutput(record)"
                type="link"
                size="small"
                @click="emit('draft', String(record.id))"
              >制作工程图</a-button>
              <span v-else-if="!isTranscode" class="production-result-muted">—</span>
            </a-space>
          </template>
        </a-table-column>
        <template #expandedRowRender="{ record }">
          <PaginatedTableRegion
            v-slot="{ records: episodes, offset }"
            class="production-episode-list"
            :items="record.episodes"
            :page-sizes="[8, 16, 32]"
            :label="`${record.name}的分集`"
            unit="集"
          >
            <a-table
              class="production-episode-table"
              :data-source="episodes"
              :pagination="false"
              table-layout="fixed"
              row-key="name"
              size="small"
            >
              <a-table-column title="集序" :width="64">
                <template #default="{ index }"><span class="mono">{{ String(offset + index + 1).padStart(2, '0') }}</span></template>
              </a-table-column>
              <a-table-column title="分集文件" data-index="name">
                <template #default="{ text }"><span class="production-episode-name" :title="text">{{ text }}</span></template>
              </a-table-column>
              <a-table-column title="状态" :width="82">
                <template #default="{ record: episode }">
                  <a-tag :color="stateColor(episode.state)">{{ stateLabel(episode.state) }}</a-tag>
                </template>
              </a-table-column>
              <a-table-column title="进度" :width="112">
                <template #default="{ record: episode }">
                  <div class="production-progress">
                    <a-progress :percent="episodeProgress(episode)" :stroke-color="progressColor(episode.state)" size="small" :show-info="false" />
                    <span>{{ episodeProgress(episode) }}%</span>
                  </div>
                </template>
              </a-table-column>
              <a-table-column title="说明" data-index="message">
                <template #default="{ text }"><span class="production-result-note" :title="text">{{ text || '—' }}</span></template>
              </a-table-column>
              <a-table-column title="操作" :width="94">
                <template #default="{ record: episode }">
                  <a-button v-if="episode.output" type="link" size="small" @click="emit('open', String(record.id), String(episode.name))">打开目录</a-button>
                  <a-button
                    v-else-if="run.kind === 'draft' && episode.state === 'failed' && !locked"
                    type="link"
                    size="small"
                    @click="emit('retry', String(record.id), String(episode.name))"
                  >
                    重试本集
                  </a-button>
                  <span v-else class="production-result-muted">—</span>
                </template>
              </a-table-column>
            </a-table>
          </PaginatedTableRegion>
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

.production-result-list,
.production-episode-list {
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  overflow: hidden;
}

.production-episode-list {
  background: var(--surface);

  > :deep(.paginated-table-scroll) {
    flex: 0 0 auto;
    block-size: clamp(120px, calc(100cqh - 186px), 236px);
    isolation: isolate;
  }
}

.production-result-table :deep(.ant-table-thead) {
  position: sticky;
  inset-block-start: 0;
  z-index: 2;
}
.production-progress {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}

.production-progress :deep(.ant-progress) {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
}

.production-progress span {
  flex: 0 0 34px;
  color: var(--ink-500);
  font-size: 12px;
  text-align: right;
}

.production-result-stage {
  color: var(--info);
  font-size: 12px;
}

.production-result-note {
  display: block;
  color: var(--ink-500);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.production-result-muted {
  color: var(--ink-400);
}

.production-episode-name {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.production-result-table :deep(.ant-table-tbody > .ant-table-expanded-row > td.ant-table-cell) {
  padding: var(--sp-2) var(--sp-3) var(--sp-3) 40px;
  background: var(--surface-alt);
}

.production-episode-table :deep(.ant-table) { margin: 0 !important; }

.production-episode-table :deep(.ant-tag) {
  margin-inline-end: 0;
}

.production-result-table :deep(.ant-btn-link) { padding-inline: var(--sp-1); }
</style>
