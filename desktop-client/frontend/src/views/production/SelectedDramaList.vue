<script setup lang="ts">
import type { SelectedDrama } from '../../../../shared/production'
import PaginatedTableRegion from '../../components/PaginatedTableRegion.vue'
import { formatMediaSize } from '../../stores/production'

defineProps<{ dramas: SelectedDrama[]; paginated?: boolean }>()

function sizeOf(drama: SelectedDrama): string {
  return formatMediaSize(drama.episodes.reduce((sum, { bytes }) => sum + (bytes ?? 0), 0))
}

function canExpand(drama: SelectedDrama): boolean {
  return drama.episodes.length > 0
}
</script>

<template>
  <PaginatedTableRegion
    v-slot="{ records: pageDramas }"
    :class="{ 'selected-drama-list--bounded': paginated }"
    :items="dramas"
    :page-sizes="paginated ? [6, 12, 24] : undefined"
    label="剧目"
    unit="部"
  >
    <a-table
      class="selected-drama-table"
      :data-source="pageDramas"
      :row-expandable="canExpand"
      :default-expand-all-rows="dramas.length <= 2"
      :pagination="false"
      table-layout="fixed"
      row-key="name"
      size="small"
    >
      <a-table-column title="剧目" data-index="name">
        <template #default="{ record }">
          <strong class="selected-drama-name" :title="record.name">{{ record.name }}</strong>
          <div v-if="record.outputTitle && record.outputTitle !== record.name" class="selected-drama-title" :title="record.outputTitle">
            {{ record.outputTitle }}
          </div>
        </template>
      </a-table-column>
      <a-table-column title="状态" :width="96">
        <template #default><a-tag color="default">待开始</a-tag></template>
      </a-table-column>
      <a-table-column title="转码进度" :width="160">
        <template #default>
          <div class="selected-progress"><a-progress :percent="0" size="small" :show-info="false" /><span>0%</span></div>
        </template>
      </a-table-column>
      <a-table-column title="分集 / 大小" :width="130">
        <template #default="{ record }">{{ record.episodes.length }} 集<small>{{ sizeOf(record) }}</small></template>
      </a-table-column>
      <template #expandedRowRender="{ record }">
        <PaginatedTableRegion
          v-slot="{ records: pageEpisodes, offset }"
          class="selected-episode-list"
          :items="record.episodes"
          :label="`${record.name}的分集`"
          :page-sizes="[8, 16, 32]"
          unit="集"
        >
          <a-table class="selected-episode-table" :data-source="pageEpisodes" :pagination="false" table-layout="fixed" row-key="name" size="small">
            <a-table-column title="集序" :width="64">
              <template #default="{ index }"><span class="mono">{{ String(offset + index + 1).padStart(2, '0') }}</span></template>
            </a-table-column>
            <a-table-column title="分集文件" data-index="name">
              <template #default="{ text }"><span class="selected-episode-name" :title="text">{{ text }}</span></template>
            </a-table-column>
            <a-table-column title="状态" :width="96">
              <template #default><a-tag color="default">待开始</a-tag></template>
            </a-table-column>
            <a-table-column title="进度" :width="150">
              <template #default>
                <div class="selected-progress"><a-progress :percent="0" size="small" :show-info="false" /><span>0%</span></div>
              </template>
            </a-table-column>
          </a-table>
        </PaginatedTableRegion>
      </template>
    </a-table>
  </PaginatedTableRegion>
</template>

<style scoped lang="scss">
.selected-drama-list--bounded {
  flex: 1 1 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  overflow: hidden;

  > :deep(.paginated-table-scroll) {
    flex: 1 1 0;
    container-type: size;
  }
}

.selected-drama-table {
  :deep(.ant-table-tbody > .ant-table-expanded-row > td.ant-table-cell) {
    padding: var(--sp-2) var(--sp-3) var(--sp-3) 40px;
    background: var(--surface-alt);
  }

  :deep(.ant-table-thead) {
    position: sticky;
    inset-block-start: 0;
    z-index: 2;
  }
}

.selected-episode-list {
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);

  > :deep(.paginated-table-scroll) {
    // 预留母表表头、剧目行和分集分页的高度。
    flex: 0 0 auto;
    block-size: clamp(120px, calc(100cqh - 172px), 236px);
    border-radius: var(--radius-md) var(--radius-md) 0 0;
    isolation: isolate;
  }
}

.selected-drama-title {
  color: var(--ink-500);
  font-size: 12px;
}

.selected-progress {
  display: flex;
  align-items: center;
  gap: var(--sp-2);

  :deep(.ant-progress) {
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

.selected-episode-table {
  // Ant Design Vue 的紧凑嵌套表样式会为子表添加负边距。
  :deep(.ant-table) { margin: 0 !important; }
  :deep(.ant-tag) { margin-inline-end: 0; }
}

.selected-drama-name,
.selected-drama-title,
.selected-episode-name {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

small {
  display: block;
  color: var(--ink-500);
  font-size: 12px;
}
</style>
