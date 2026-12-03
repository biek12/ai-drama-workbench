<script setup lang="ts">
import { FolderOpenOutlined, SearchOutlined } from '@ant-design/icons-vue'
import { Pagination as APagination } from 'ant-design-vue'
import { ref, useId, watch } from 'vue'
import PageHeading from './PageHeading.vue'
import { libraryPageSizes } from './useDramaLibraryPagination'

defineProps<{
  title: string
  metrics?: { dramas: number; episodes: number }
  directory?: string
  total: number
  loading: boolean
  emptyText: string
}>()

const search = defineModel<string>('search', { required: true })
const page = defineModel<number>('page', { required: true })
const pageSize = defineModel<number>('pageSize', { required: true })
const headingId = useId()
const locationId = useId()
const tableScroll = ref<HTMLDivElement>()
const tableScrolled = ref(false)

function syncTableScroll() {
  tableScrolled.value = (tableScroll.value?.scrollTop ?? 0) > 2
}

watch([search, page, pageSize], () => {
  if (tableScroll.value) tableScroll.value.scrollTop = 0
  tableScrolled.value = false
})
</script>

<template>
  <div class="library-page">
    <PageHeading :title="title" class="library-masthead">
      <div v-if="metrics || $slots.actions" class="library-masthead-actions">
        <dl v-if="metrics" class="library-metrics">
          <div><dt>在库剧目</dt><dd>{{ metrics.dramas }}</dd></div>
          <div><dt>源素材集数</dt><dd>{{ metrics.episodes }}</dd></div>
        </dl>
        <slot name="actions" />
      </div>
    </PageHeading>

    <section class="drama-library" :class="{ 'library-with-rows': total > 0 }" :aria-labelledby="headingId">
      <div class="library-location" role="group" :aria-labelledby="locationId">
        <div class="library-location-icon"><FolderOpenOutlined aria-hidden="true" /></div>
        <div class="library-location-body">
          <span :id="locationId">工作目录</span>
          <div v-if="directory" class="library-path" :title="directory">{{ directory }}</div>
          <div v-else class="library-location-hint">选择包含各部剧子目录的文件夹。</div>
        </div>
        <slot name="directory-actions" />
      </div>
      <div v-if="$slots.notice" class="library-notice"><slot name="notice" /></div>
      <header class="library-header">
        <div>
          <h2 :id="headingId">剧目素材</h2>
          <p v-if="search.trim()">找到 {{ total }} 部剧</p>
        </div>
        <a-input v-model:value="search" allow-clear class="library-search" aria-label="搜索剧名" placeholder="搜索原剧名或新剧名">
          <template #prefix><SearchOutlined /></template>
        </a-input>
      </header>

      <a-spin wrapper-class-name="library-loading" :spinning="loading" tip="正在读取素材">
        <div
          v-if="total"
          ref="tableScroll"
          class="library-table-wrap"
          :class="{ 'is-scrolled': tableScrolled }"
          role="region"
          aria-label="剧目列表"
          tabindex="0"
          @scroll.passive="syncTableScroll"
        >
          <slot />
        </div>
        <a-empty v-else-if="!loading" class="library-empty" :description="emptyText" />
        <div v-else class="library-empty" aria-hidden="true" />
        <nav v-if="total" class="library-pagination" aria-label="剧目分页">
          <APagination v-model:current="page" :page-size="pageSize" :total="total"
            :show-total="(count: number) => '共 ' + count + ' 部剧'" :show-size-changer="false" show-less-items size="small" />
          <a-select v-model:value="pageSize" aria-label="每页剧目数" :options="libraryPageSizes" size="small" />
        </nav>
      </a-spin>
    </section>
  </div>
</template>

<style scoped lang="scss">
.library-page {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.library-masthead {
  flex-shrink: 0;
  align-items: center;
  min-height: 80px;
  margin-bottom: var(--sp-4);
  padding: var(--sp-3) var(--sp-5);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
  background-image: var(--overview-background, none);
}

.library-masthead-actions,
.library-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--sp-3) var(--sp-5);
}

.library-metrics {
  margin: 0;

  > div {
    display: grid;
    min-inline-size: 80px;
    padding-inline-start: var(--sp-4);
    border-inline-start: 1px solid var(--line-strong);
  }
  dt { grid-row: 2; color: var(--ink-500); font-size: 12px; }
  dd { margin: 0; font-size: 24px; line-height: 1.15; font-weight: 700; font-variant-numeric: tabular-nums; }
}

.drama-library {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--card-shadow);

  &.library-with-rows { flex-grow: 1; }
}

.library-location,
.library-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--sp-3);
  flex-shrink: 0;
  padding: var(--sp-3) var(--sp-4);
}

.library-location {
  border-block-end: 1px solid var(--line);
  background: var(--surface-alt);
}

.library-location-icon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: var(--radius-md);
  background: var(--surface);
  color: var(--ink-700);
  font-size: 16px;
}

.library-location-body {
  flex: 1 1 210px;
  min-width: 0;
}

.library-location-body > span { font-weight: 650; }
.library-header { justify-content: space-between; padding: var(--sp-4); }
.library-header h2 { margin: 0; font-size: 16px; font-weight: 700; }
.library-search { width: min(100%, 260px); }

.library-location-hint,
.library-path,
.library-header p {
  margin: 3px 0 0;
  color: var(--ink-500);
  font-size: 13px;
}

.library-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.library-notice {
  flex-shrink: 0;

  > :slotted(.ant-alert) { margin: var(--sp-3) var(--sp-4) 0; }
}

.library-loading,
.library-loading :deep(.ant-spin-container) {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
}

.library-table-wrap {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  scroll-padding-block-start: 40px;
  scrollbar-gutter: stable;

  :deep(.ant-table-thead) {
    position: sticky;
    inset-block-start: 0;
    z-index: 2;
  }

  :deep(.ant-table-thead > tr > th) {
    background: var(--surface-alt);
    color: var(--ink-500);
    font-size: 12px;
    font-weight: 600;
  }
}

.library-pagination {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--sp-2);
  flex-shrink: 0;
  padding: var(--sp-2) var(--sp-3);
  border-top: 1px solid var(--line);
}

.library-empty {
  flex: 0 1 auto;
  margin: 0;
  padding: var(--sp-6);
}

@media (max-height: 760px) {
  .library-masthead { min-height: 62px; margin-bottom: var(--sp-3); padding-block: var(--sp-2); }
}
</style>
