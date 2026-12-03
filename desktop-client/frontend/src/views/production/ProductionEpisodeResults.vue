<script setup lang="ts">
import { computed } from 'vue'
import { productionStateColors, productionStateLabels, type ProductionDramaResult, type ProductionEpisodeResult } from '../../../../shared/production'
import PaginatedTableRegion from '../../components/PaginatedTableRegion.vue'

const props = defineProps<{
  dramas: ProductionDramaResult[]
  label: string
  nested?: boolean
  retryable?: boolean
}>()
const emit = defineEmits<{
  open: [dramaId: string, episode: string]
  retry: [dramaId: string, episode: string]
}>()

const rows = computed(() => props.dramas.flatMap((drama) =>
  drama.episodes.map((episode) => ({
    key: JSON.stringify([drama.id, episode.name]),
    dramaId: drama.id,
    version: drama.name,
    episode,
  })),
))

const progressColors: Record<ProductionEpisodeResult['state'], string> = {
  waiting: 'var(--line-strong)', working: 'var(--info)', succeeded: 'var(--monitor)', failed: 'var(--danger)',
}

function episodeProgress(episode: ProductionEpisodeResult): number {
  if (episode.state === 'succeeded') return 100
  return episode.state === 'working' ? 60 : 0
}
</script>

<template>
  <PaginatedTableRegion
    v-slot="{ records, offset }"
    class="production-episode-list"
    :class="{ 'production-episode-list--nested': nested }"
    :items="rows"
    :page-sizes="[8, 16, 32]"
    :label="label"
    unit="集"
  >
    <a-table
      class="production-episode-table"
      :data-source="records"
      :pagination="false"
      table-layout="fixed"
      row-key="key"
      size="small"
    >
      <a-table-column title="集序" :width="64">
        <template #default="{ index }"><span class="mono">{{ String(offset + index + 1).padStart(2, '0') }}</span></template>
      </a-table-column>
      <a-table-column v-if="dramas.length > 1" title="成片版本" data-index="version">
        <template #default="{ text }"><span class="production-episode-name" :title="text">{{ text }}</span></template>
      </a-table-column>
      <a-table-column title="分集文件">
        <template #default="{ record }">
          <span class="production-episode-name" :title="record.episode.name">{{ record.episode.name }}</span>
        </template>
      </a-table-column>
      <a-table-column title="状态" :width="82">
        <template #default="{ record: { episode } }">
          <a-tag :color="productionStateColors[episode.state as ProductionEpisodeResult['state']]">
            <span class="status-dot"></span>{{ productionStateLabels[episode.state as ProductionEpisodeResult['state']] }}
          </a-tag>
        </template>
      </a-table-column>
      <a-table-column title="进度" :width="112">
        <template #default="{ record: { episode } }">
          <div class="production-progress">
            <a-progress :percent="episodeProgress(episode)" :stroke-color="progressColors[episode.state as ProductionEpisodeResult['state']]" size="small" :show-info="false" />
            <span>{{ episodeProgress(episode) }}%</span>
          </div>
        </template>
      </a-table-column>
      <a-table-column title="说明">
        <template #default="{ record }">
          <span class="production-result-note" :title="record.episode.message">{{ record.episode.message || '—' }}</span>
        </template>
      </a-table-column>
      <a-table-column title="操作" :width="94">
        <template #default="{ record: { dramaId, episode } }">
          <a-button v-if="episode.output" type="link" size="small" @click="emit('open', dramaId, episode.name)">打开目录</a-button>
          <a-button
            v-else-if="retryable && episode.state === 'failed'"
            type="link"
            size="small"
            @click="emit('retry', dramaId, episode.name)"
          >重试本集</a-button>
          <span v-else class="production-result-muted">—</span>
        </template>
      </a-table-column>
      <template #emptyText><a-empty description="还没有分集结果" /></template>
    </a-table>
  </PaginatedTableRegion>
</template>

<style scoped lang="scss">
.production-episode-list {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.production-episode-list--nested > :deep(.paginated-table-scroll) {
  flex: 0 0 auto;
  max-block-size: clamp(140px, calc(100cqh - 186px), 280px);
  isolation: isolate;
}

:root[data-material='softglass'] .production-episode-list {
  border-color: var(--line);
  background: rgb(255 255 255 / 3%);
}

:root[data-material='softglass'][data-scheme='light'] .production-episode-list {
  background: rgb(255 255 255 / 55%);
}

.production-episode-table :deep(.ant-table) { margin: 0 !important; }
.production-episode-table :deep(.ant-tag) { margin-inline-end: 0; }
</style>
