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
const preferredPageSize = ref<number | 'auto'>('auto')
const tableScroll = ref<HTMLDivElement>()
const tableWidth = ref(0)
const groups = computed(() => {
  const availableGroups = tableWidth.value ? Math.floor(tableWidth.value / 440) : 2
  return Math.max(1, Math.min(5, props.episodes.length, availableGroups))
})
const automaticPageSize = computed(() => groups.value >= 4 ? 24 : groups.value === 3 ? 12 : 8)
const pageSize = computed(() => preferredPageSize.value === 'auto' ? automaticPageSize.value : preferredPageSize.value)
const pageSizeOptions = computed(() => [
  { value: 'auto', label: `${automaticPageSize.value} 集/页（自适应）` },
  ...[8, 12, 16, 24, 32].map((value) => ({ value, label: `${value} 集/页` })),
])
const rows = computed(() => {
  const start = (page.value - 1) * pageSize.value
  const entries = props.episodes.slice(start, start + pageSize.value).map((episode, index) => ({
    ...episode,
    number: start + index + 1,
  }))
  const groupCount = groups.value
  return Array.from({ length: Math.ceil(entries.length / groupCount) }, (_, index) =>
    entries.slice(index * groupCount, (index + 1) * groupCount))
})

watch(tableScroll, (element, _, onCleanup) => {
  if (!element) return
  const updateWidth = () => {
    if (element.clientWidth) tableWidth.value = element.clientWidth
  }
  updateWidth()
  const observer = new ResizeObserver(updateWidth)
  observer.observe(element)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

watch([() => props.episodes.length, pageSize], ([total, size], [, previousSize]) => {
  const first = (page.value - 1) * previousSize
  page.value = Math.min(Math.floor(first / size) + 1, Math.max(1, Math.ceil(total / size)))
})
watch([page, pageSize], () => {
  if (tableScroll.value) tableScroll.value.scrollTop = 0
})
</script>

<template>
  <div class="episode-panel">
    <div ref="tableScroll" class="episode-scroll" role="region" :aria-label="`${dramaName}的分集列表`" tabindex="0">
      <table class="episode-table" :aria-label="`${dramaName}的分集文件`">
        <colgroup v-for="group in groups" :key="group">
          <col class="episode-number-column" />
          <col />
          <col class="episode-size-column" />
        </colgroup>
        <thead>
          <tr>
            <template v-for="group in groups" :key="group">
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
            <td v-if="row.length < groups" :colspan="(groups - row.length) * 3"></td>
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
      <a-select v-model:value="preferredPageSize" :aria-label="`${dramaName}的每页分集数`" :options="pageSizeOptions" size="small" />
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
  max-block-size: clamp(132px, 22dvh, 304px);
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

  :is(th, td):nth-child(3n + 4) { border-inline-start: 1px solid var(--line); }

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
