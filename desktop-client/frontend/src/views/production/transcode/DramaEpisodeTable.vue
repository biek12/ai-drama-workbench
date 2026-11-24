<script setup lang="ts">
import { Pagination as APagination } from 'ant-design-vue'
import { computed, ref, watch } from 'vue'
import type { DramaEpisode } from '../../../../../shared/production'
import { formatMediaSize } from '../../../stores/production'

const props = defineProps<{
  dramaName: string
  episodes: DramaEpisode[]
}>()

const page = ref(1)
const pageSize = ref(8)
const pageSizeOptions = [8, 16, 32].map((value) => ({ value, label: `${value} 集/页` }))
const tableScroll = ref<HTMLDivElement>()
const rows = computed(() => {
  const start = (page.value - 1) * pageSize.value
  const entries = props.episodes.slice(start, start + pageSize.value).map((episode, index) => ({
    ...episode,
    number: start + index + 1,
  }))
  return Array.from({ length: Math.ceil(entries.length / 2) }, (_, index) => entries.slice(index * 2, index * 2 + 2))
})

watch([() => props.episodes.length, pageSize], ([total, size]) => {
  page.value = Math.min(page.value, Math.max(1, Math.ceil(total / size)))
})
watch([page, pageSize], () => {
  if (tableScroll.value) tableScroll.value.scrollTop = 0
})
</script>

<template>
  <div class="episode-panel">
    <div ref="tableScroll" class="episode-scroll" role="region" :aria-label="`${dramaName}的分集列表`" tabindex="0">
      <table class="episode-table" :aria-label="`${dramaName}的分集文件`">
        <colgroup v-for="group in 2" :key="group">
          <col class="episode-number-column" />
          <col />
          <col class="episode-size-column" />
        </colgroup>
        <thead>
          <tr>
            <template v-for="group in 2" :key="group">
              <th scope="col">集序</th>
              <th scope="col">分集文件</th>
              <th scope="col">大小</th>
            </template>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, index) in rows" :key="index">
            <template v-for="episode in row" :key="episode.number">
              <td class="mono">{{ String(episode.number).padStart(2, '0') }}</td>
              <td :title="episode.name">{{ episode.name }}</td>
              <td class="episode-size">{{ episode.bytes === null ? '无法读取' : formatMediaSize(episode.bytes) }}</td>
            </template>
            <td v-if="row.length === 1" colspan="3"></td>
          </tr>
        </tbody>
      </table>
    </div>

    <nav class="episode-pagination" :aria-label="`${dramaName}的分集分页`">
      <APagination
        v-model:current="page"
        :page-size="pageSize"
        :total="episodes.length"
        :show-total="(total) => `共 ${total} 集`"
        :show-size-changer="false"
        show-less-items
        size="small"
      />
      <a-select v-model:value="pageSize" :aria-label="`${dramaName}的每页分集数`" :options="pageSizeOptions" size="small" />
    </nav>
  </div>
</template>

<style scoped lang="scss">
.episode-panel {
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.episode-scroll {
  // 给母表的表头、剧目行及分集分页留出空间。
  block-size: clamp(102px, calc(100cqh - 164px), 170px);
  overflow: auto;
  scroll-padding-block-start: 34px;
  border-radius: var(--radius-md) var(--radius-md) 0 0;
  scrollbar-gutter: stable;
}

.episode-table {
  width: 100%;
  table-layout: fixed;
  border-spacing: 0;
  border-collapse: separate;
  font-size: 13px;

  thead {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
  }

  th,
  td {
    height: 34px;
    padding-inline: var(--sp-2);
    overflow: hidden;
    border-bottom: 1px solid var(--line);
    text-align: left;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  :is(th, td):nth-child(4) { border-inline-start: 1px solid var(--line); }

  th {
    background: var(--surface-alt);
    color: var(--ink-500);
    font-size: 12px;
    font-weight: 600;
  }
}

.episode-number-column { width: 48px; }
.episode-size-column { width: 84px; }

.episode-size {
  color: var(--ink-500);
  font-size: 12px;
}

.episode-pagination {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  border-top: 1px solid var(--line);
}
</style>
