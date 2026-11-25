<script setup lang="ts">
import { PlusOutlined, ReloadOutlined, RightOutlined } from '@ant-design/icons-vue'
import { App, Tooltip as ATooltip } from 'ant-design-vue'
import { computed, onMounted, ref, watch } from 'vue'
import type { LibraryDrama } from '../../../../shared/production'
import { materialRequest } from '../../api/materials'
import { mediaRequest } from '../../api/media'
import { errorMessage } from '../../api/settings'
import DramaLibraryLayout from '../../components/DramaLibraryLayout.vue'
import { useDramaLibraryPagination } from '../../components/useDramaLibraryPagination'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
import { formatMediaSize } from '../../stores/production'
import { ipcMode } from '../../utils/ipcRenderer.js'
import RemakeImportDialog from './RemakeImportDialog.vue'
import { useRemakeLibrary } from './useRemakeLibrary'

const { message } = App.useApp()
const { production, imports, dramas, reading, readError, load, accept } = useRemakeLibrary()
const search = ref('')
const importOpen = ref(false)
const projectTitles = ref<Record<string, string>>({})
const titlesError = ref('')
const preview = ipcMode === 'mock'
const columns = [
  { title: '原剧名', key: 'original', width: '24%' },
  { title: '项目剧名', key: 'project' },
  { title: '分集 / 大小', key: 'episodes', width: 'var(--library-info-width)' },
  { title: '操作', key: 'actions', width: 'var(--library-actions-width)' },
]
const rows = computed(() => {
  const imported = new Map(imports.value.map(({ id }, index) => [id, index]))
  const ordered = [...dramas.value].sort((left, right) =>
    (imported.get(left.id) ?? imports.value.length) - (imported.get(right.id) ?? imports.value.length))
  return ordered.map((drama) => {
    const episodes = drama.episodes.filter(({ bytes }) => bytes && bytes > 0)
    return {
      id: drama.id, original: drama.name, outputTitle: drama.outputTitle,
      project: projectTitles.value[drama.id] || drama.outputTitle.trim() || drama.name,
      imported: imported.has(drama.id),
      count: episodes.length, size: formatMediaSize(episodes.reduce((sum, { bytes }) => sum + (bytes ?? 0), 0)),
      error: drama.error,
    }
  })
})
const items = computed(() => {
  const query = search.value.trim().toLocaleLowerCase()
  return rows.value.filter(({ original, outputTitle, project }) =>
    [original, outputTitle, project].some((title) => title.toLocaleLowerCase().includes(query)))
})
const total = computed(() => rows.value.reduce((count, row) => count + row.count, 0))
const { page, pageSize, pageItems: currentRows } = useDramaLibraryPagination(items, search)
const detail = (dramaId: string) => ({ name: RouteName.scriptFactoryDetail, params: { dramaId } })

watch(() => production.library?.directory, () => { page.value = 1 })

async function openDirectory() {
  try {
    await mediaRequest('controller/media/openWorkDirectory')
  } catch (cause) {
    void message.error(errorMessage(cause))
  }
}

function acceptImport(drama: LibraryDrama) {
  accept(drama)
  search.value = ''
  page.value = 1
  importOpen.value = false
  void message.success('已导入 ' + (drama.outputTitle || drama.name))
}

onMounted(async () => {
  await Promise.all([load(), materialRequest('controller/materials/listPipelineTitles', undefined).then((value) => {
    projectTitles.value = value
  }).catch((cause: unknown) => { titlesError.value = errorMessage(cause) })])
})
</script>

<template>
  <DramaLibraryLayout
    v-model:search="search"
    v-model:page="page"
    v-model:page-size="pageSize"
    title="剧本逆向工厂"
    :metrics="{ dramas: rows.length, episodes: total }"
    :directory="production.library?.directory"
    :total="items.length"
    :loading="reading || production.busy"
    :empty-text="search.trim() ? '没有匹配的剧目' : '导入剧目或选择工作目录后开始制作'"
  >
    <template #actions>
      <a-button v-if="!preview" type="primary" :disabled="reading" @click="importOpen = true">
        <template #icon><PlusOutlined /></template>导入剧目
      </a-button>
      <ATooltip v-else title="请在桌面客户端导入本机剧集">
        <span><a-button type="primary" disabled><PlusOutlined /> 导入剧目</a-button></span>
      </ATooltip>
    </template>

    <template #directory-actions>
      <a-space wrap>
        <a-button v-if="!preview" size="small" :disabled="reading || production.busy || !production.library?.directory" @click="openDirectory">打开目录</a-button>
        <a-button size="small" :type="production.library?.directory ? 'default' : 'primary'"
          :disabled="reading || production.busy" @click="production.readLibrary(true)">选择目录</a-button>
        <a-button size="small" :loading="reading || production.busy" @click="load(true)">
          <template #icon><ReloadOutlined /></template>重新扫描
        </a-button>
      </a-space>
    </template>

    <template v-if="readError || production.error || titlesError" #notice>
      <a-alert type="warning" show-icon :message="readError || production.error || titlesError" />
    </template>

    <a-table class="library-table factory-table" :columns="columns" :data-source="currentRows"
      :pagination="false" :show-expand-column="false" size="small" row-key="id" table-layout="fixed">
      <template #bodyCell="{ column, record }">
        <div v-if="column.key === 'original'" class="factory-name">
          <RouterLink :to="detail(record.id)" :title="record.original">{{ record.original }}</RouterLink>
          <a-tag v-if="record.imported">本机导入</a-tag>
        </div>
        <template v-else-if="column.key === 'project'">
          <span v-if="record.project !== record.original" class="factory-project-title" :title="record.project">{{ record.project }}</span>
          <span v-else class="factory-muted" aria-label="沿用原剧名" title="沿用原剧名">—</span>
        </template>
        <template v-else-if="column.key === 'episodes'">
          <div v-if="record.count" class="factory-episode-info"><span>{{ record.count }} 集</span><small>{{ record.size }}</small></div>
          <span v-else class="factory-muted" :title="record.error">{{ record.error || '暂无视频' }}</span>
        </template>
        <RouteButton v-else-if="column.key === 'actions'" type="link" size="small" :to="detail(record.id)">进入流水线 <RightOutlined aria-hidden="true" /></RouteButton>
      </template>
    </a-table>
  </DramaLibraryLayout>

  <RemakeImportDialog v-if="importOpen" @close="importOpen = false" @imported="acceptImport" />
</template>

<style scoped lang="scss">
.factory-table {
  min-inline-size: 610px;
  --library-info-width: 104px;
  --library-actions-width: 126px;

  :deep(.ant-table), :deep(.ant-table-container) { border-radius: 4px; }
  :deep(.ant-table) { background: var(--surface); }
  :deep(.ant-table-container table > thead > tr:first-child > :first-child) { border-start-start-radius: 4px; }
  :deep(.ant-table-container table > thead > tr:first-child > :last-child) { border-start-end-radius: 4px; }

  :deep(.ant-table-container table > :is(thead, tbody) > tr > :is(th, td)) { padding-inline: var(--sp-3); }
  :deep(.ant-table-tbody .ant-btn-link) { padding-inline: 2px; white-space: nowrap; }
}

.factory-name {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  min-width: 0;

  a { color: var(--ink-900); font-weight: 650; }
  a:hover, a:focus-visible { color: var(--signal); }
  :deep(.ant-tag) { flex-shrink: 0; margin: 0; }
}

.factory-name a,
.factory-project-title {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.factory-episode-info span { font-variant-numeric: tabular-nums; }
.factory-episode-info small { display: block; }
.factory-episode-info small, .factory-muted { color: var(--ink-500); font-size: 12px; }

@media (min-width: 1800px) {
  .factory-table {
    --library-info-width: 160px;
    --library-actions-width: 176px;
  }
}
</style>
