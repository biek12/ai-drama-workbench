<script setup lang="ts">
import {
  DownOutlined, RightOutlined, EllipsisOutlined, FolderOpenOutlined,
  PlayCircleOutlined, ReloadOutlined, SearchOutlined, ThunderboltOutlined,
} from '@ant-design/icons-vue'
import { App, Dropdown as ADropdown, Menu as AMenu, MenuItem as AMenuItem, Pagination as APagination, Tooltip as ATooltip } from 'ant-design-vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { DramaSource, LibraryDrama } from '../../../../../shared/production'
import { mediaRequest } from '../../../api/media'
import { materialRequest } from '../../../api/materials'
import { errorMessage } from '../../../api/settings'
import PageHeading from '../../../components/PageHeading.vue'
import MaterialsDialog from '../MaterialsDialog.vue'
import DramaEpisodeTable from './DramaEpisodeTable.vue'
import RouteButton from '../../../components/RouteButton.vue'
import { exampleTitles } from '../../../demo/production'
import { RouteName } from '../../../router/names'
import { canUseDrama, formatMediaSize, useProductionStore } from '../../../stores/production'
import { ipcMode } from '../../../utils/ipcRenderer'

const production = useProductionStore()
const { message } = App.useApp()
const router = useRouter()
const search = ref('')
const dramaPage = ref(1)
const dramaPageSize = ref(12)
const dramaPageSizeOptions = [12, 24, 48].map((value) => ({ value, label: `${value} 部/页` }))
const dramaTableScroll = ref<HTMLDivElement>()
const expandedRowKeys = ref<string[]>([])
const titleOptions = ref(new Map<string, string[]>())
const generatingTitles = ref(new Set<string>())
const supplement = ref<LibraryDrama[]>([])
const isMock = ipcMode === 'mock'
let isMounted = false

const dramas = computed(() => production.library?.dramas ?? [])
const actionsBlocked = computed(() => production.busy || !!production.library?.scanError)
const visible = computed(() => {
  const term = search.value.trim().toLowerCase()
  return dramas.value.filter(({ name }) => name.toLowerCase().includes(term) ||
    production.outputTitles.get(name)?.toLowerCase().includes(term))
})
const selectable = computed(() => visible.value.filter(canUseDrama))
const episodeCount = computed(() => dramas.value.reduce((sum, drama) => sum + drama.episodes.length, 0))
const pageDramas = computed(() => {
  const start = (dramaPage.value - 1) * dramaPageSize.value
  return visible.value.slice(start, start + dramaPageSize.value)
})

onMounted(() => {
  isMounted = true
  void production.readLibrary()
})
onUnmounted(() => { isMounted = false })

watch(() => production.library?.directory, () => {
  search.value = ''
  dramaPage.value = 1
  expandedRowKeys.value = []
  supplement.value = []
  titleOptions.value.clear()
})

watch(search, () => { dramaPage.value = 1 })
watch([() => visible.value.length, dramaPageSize], ([total, pageSize]) => {
  dramaPage.value = Math.min(dramaPage.value, Math.max(1, Math.ceil(total / pageSize)))
})
watch([dramaPage, dramaPageSize], () => {
  if (dramaTableScroll.value) dramaTableScroll.value.scrollTop = 0
})
watch(pageDramas, (items) => {
  if (isMock) return
  const directory = production.library?.directory
  for (const drama of items) {
    if (titleOptions.value.has(drama.name) || generatingTitles.value.has(drama.id)) continue
    void materialRequest('controller/materials/list', { dramaId: drama.id }).then((runs) => {
      const titles = runs.find((run) => run.kind === 'title' && run.state === 'done')?.titles
      if (titles?.length && isMounted && production.library?.directory === directory && !titleOptions.value.has(drama.name)) {
        titleOptions.value.set(drama.name, titles)
      }
    }).catch(() => undefined)
  }
})

function toggleExpanded(name: string): void {
  expandedRowKeys.value = expandedRowKeys.value.includes(name)
    ? expandedRowKeys.value.filter((key) => key !== name)
    : [...expandedRowKeys.value, name]
}

function onSelectionChange(keys: (string | number)[]): void {
  const selected = new Set(keys.map(String))
  production.setChecked(selectable.value.filter((drama) => selected.has(drama.name)), true)
  production.setChecked(selectable.value.filter((drama) => !selected.has(drama.name)), false)
}

const rowSelection = computed(() => ({
  selectedRowKeys: [...production.checked],
  preserveSelectedRowKeys: true,
  onChange: onSelectionChange,
  getCheckboxProps: (record: LibraryDrama) => ({
    disabled: production.busy || !canUseDrama(record),
  }),
}))

async function openWorkDirectory(): Promise<void> {
  if (isMock) {
    void message.info('请在桌面版打开工作目录')
    return
  }
  try {
    await mediaRequest('controller/media/openWorkDirectory')
  } catch (error) {
    void message.error(errorMessage(error))
  }
}

function openTranscode(items = production.selected): void {
  if (!production.begin('transcode', items)) return
  void router.push({ name: RouteName.tasks, query: { kind: 'transcode', view: 'current' } })
}

function openDraft(items = production.selected): void {
  if (production.begin('draft', items)) void router.push({ name: RouteName.draft })
}

function openSupplement(items = production.selected): void {
  supplement.value = items
}

function applyTitleOptions(drama: LibraryDrama, titles: string[]): void {
  const firstTitle = titles[0]
  if (!firstTitle) return
  titleOptions.value.set(drama.name, titles)
  if (!production.outputTitles.get(drama.name)?.trim()) production.setOutputTitle(drama, firstTitle)
}

async function generateTitles(items = production.selected): Promise<void> {
  if (isMock) {
    for (const drama of items) applyTitleOptions(drama, exampleTitles.get(drama.name) ?? [])
    return
  }
  const directory = production.library?.directory
  const currentView = () => isMounted && production.library?.directory === directory
  const candidates = items.filter((drama) => canUseDrama(drama) && !generatingTitles.value.has(drama.id))
  for (const drama of candidates) generatingTitles.value.add(drama.id)
  try {
    for (const drama of candidates) {
      if (!currentView()) return
      try {
        let run = await materialRequest('controller/materials/start', { dramaId: drama.id, kind: 'title' })
        while (currentView() && run.state === 'working' && run.message !== '云端结果待核实') {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 4000))
          if (!currentView()) return
          run = await materialRequest('controller/materials/check', { id: run.id })
        }
        if (!currentView()) return
        if (run.state === 'done' && run.titles?.length) applyTitleOptions(drama, run.titles)
        else void message.warning(drama.name + '：' + (run.message ?? 'AI 剧名生成失败'))
      } catch (error) {
        if (currentView()) void message.error(drama.name + '：' + errorMessage(error))
      } finally {
        generatingTitles.value.delete(drama.id)
      }
    }
  } finally {
    for (const drama of candidates) generatingTitles.value.delete(drama.id)
  }
}

function sizeOf(drama: DramaSource): string {
  return formatMediaSize(drama.episodes.reduce((sum, { bytes }) => sum + (bytes ?? 0), 0))
}

function canExpand(drama: LibraryDrama): boolean {
  return drama.episodes.length > 0
}
</script>

<template>
  <div class="library-page">
    <PageHeading title="剧目管理" class="library-masthead">
      <dl v-if="production.library" class="library-metrics">
        <div><dt>在库剧目</dt><dd>{{ dramas.length }}</dd></div>
        <div><dt>源素材集数</dt><dd>{{ episodeCount }}</dd></div>
      </dl>
    </PageHeading>

    <section class="drama-library" aria-labelledby="drama-library-heading">
      <div class="library-location" role="group" aria-labelledby="library-location-heading">
        <div class="library-location-icon"><FolderOpenOutlined aria-hidden="true" /></div>
        <div class="library-location-body">
          <span id="library-location-heading">工作目录</span>
          <div v-if="production.library?.directory" class="library-path" :title="production.library.directory">
            {{ production.library.directory }}
          </div>
          <div v-else class="library-location-hint">选择包含各部剧子目录的文件夹。</div>
        </div>
        <a-space wrap>
          <a-button size="small" :disabled="production.busy || !production.library?.directory" @click="openWorkDirectory">打开目录</a-button>
          <a-button size="small" :type="production.library?.directory ? 'default' : 'primary'"
            :disabled="production.busy" @click="production.readLibrary(true)">选择目录</a-button>
          <a-button size="small" :disabled="production.busy || (!production.library?.directory && !production.error)"
            @click="production.readLibrary()">
            <template #icon><ReloadOutlined /></template>
            重新扫描
          </a-button>
        </a-space>
      </div>
      <a-alert v-if="production.error" class="library-error" show-icon type="error" :message="production.error"
        :description="production.library?.scanError && dramas.length ? '下方显示上次入库的资料。恢复目录后可重新扫描。' : undefined" />
      <header class="library-header">
        <div>
          <h2 id="drama-library-heading">剧目素材</h2>
          <p v-if="search.trim()">找到 {{ visible.length }} 部剧</p>
        </div>
        <a-input v-model:value="search" allow-clear class="library-search" aria-label="搜索剧名" placeholder="搜索原剧名或新剧名">
          <template #prefix><SearchOutlined /></template>
        </a-input>
      </header>

      <div v-if="production.selected.length" class="library-selection">
        <div class="library-selection-count" aria-live="polite">
          已选 <strong>{{ production.selected.length }}</strong> 部
          <a-button type="link" size="small" @click="production.checked.clear()">清空</a-button>
        </div>
        <a-space wrap>
          <ADropdown :disabled="actionsBlocked || !production.selected.length" :trigger="['click']">
            <a-button :disabled="actionsBlocked || !production.selected.length">批量操作 <DownOutlined aria-hidden="true" /></a-button>
            <template #overlay>
              <AMenu>
                <AMenuItem key="names" :disabled="!!generatingTitles.size" @click="generateTitles()">批量AI剧名</AMenuItem>
                <AMenuItem key="materials" @click="openSupplement()">补图</AMenuItem>
                <AMenuItem key="draft" @click="openDraft()">制作工程图</AMenuItem>
              </AMenu>
            </template>
          </ADropdown>
          <a-button type="primary" :disabled="actionsBlocked || !production.selected.length" @click="openTranscode()">
            <template #icon><PlayCircleOutlined /></template>
            批量转码
          </a-button>
        </a-space>
      </div>

      <a-spin wrapper-class-name="library-loading" :spinning="production.busy" tip="正在读取素材">
        <div v-if="visible.length" ref="dramaTableScroll" class="library-table-wrap" role="region" aria-label="剧目列表" tabindex="0">
          <a-table
            v-model:expanded-row-keys="expandedRowKeys"
            class="library-table"
            :data-source="pageDramas"
            :row-selection="rowSelection"
            :row-expandable="canExpand"
            :pagination="false"
            :show-expand-column="false"
            table-layout="fixed"
            size="small"
            row-key="name"
          >
            <a-table-column key="name" title="原剧名" data-index="name" width="24%">
              <template #default="{ record }">
                <button
                  v-if="canExpand(record)"
                  class="library-drama"
                  type="button"
                  :aria-expanded="expandedRowKeys.includes(record.name)"
                  :title="record.name"
                  @click.stop="toggleExpanded(record.name)"
                >
                  <DownOutlined v-if="expandedRowKeys.includes(record.name)" aria-hidden="true" />
                  <RightOutlined v-else aria-hidden="true" />
                  <span>{{ record.name }}</span>
                </button>
                <span v-else class="library-unavailable-name" :title="record.name">{{ record.name }}</span>
              </template>
            </a-table-column>
            <a-table-column key="title" title="新剧名" data-index="outputTitle">
              <template #default="{ record }">
                <div class="library-name-field">
                  <a-input
                    :value="production.outputTitles.get(record.name) ?? ''"
                    :aria-label="record.name + '的新剧名'"
                    :disabled="production.busy || !canUseDrama(record)"
                    placeholder="输入新剧名或AI生成剧名"
                    :maxlength="120"
                    @update:value="production.setOutputTitle(record, $event)"
                  />
                  <ATooltip :title="isMock ? '生成 AI 剧名（预览）' : '根据原剧名和可用剧情生成候选，费用从 AI 余额扣除'" :trigger="['hover', 'focus']">
                    <a-button
                      :aria-label="'为' + record.name + '生成 AI 剧名'"
                      :disabled="production.busy || !canUseDrama(record)"
                      :loading="generatingTitles.has(record.id)"
                      @click="generateTitles([record])"
                    >
                      <template #icon><ThunderboltOutlined /></template>
                    </a-button>
                  </ATooltip>
                  <ADropdown v-if="titleOptions.get(record.name)?.length" :disabled="production.busy" :trigger="['click']">
                    <a-button aria-label="选择候选剧名">候选 <DownOutlined aria-hidden="true" /></a-button>
                    <template #overlay>
                      <AMenu>
                        <AMenuItem
                          v-for="title in titleOptions.get(record.name)"
                          :key="title"
                          @click="production.setOutputTitle(record, title)"
                        >
                          {{ title }}
                        </AMenuItem>
                      </AMenu>
                    </template>
                  </ADropdown>
                </div>
              </template>
            </a-table-column>
            <a-table-column key="info" title="分集 / 大小" width="var(--library-info-width)">
              <template #default="{ record }">
                <template v-if="canUseDrama(record)">
                  <span>{{ record.episodes.length }} 集</span>
                  <small>{{ sizeOf(record) }}</small>
                </template>
                <span v-else class="library-unavailable">
                  {{ record.error || (record.episodes.length ? '分集待重新读取' : '无视频') }}
                </span>
              </template>
            </a-table-column>
            <a-table-column key="actions" title="操作" width="var(--library-actions-width)">
              <template #default="{ record }">
                <a-space :size="4">
                  <RouteButton type="link" size="small" :to="{ name: RouteName.dramaDetail, params: { dramaId: record.id } }">详情</RouteButton>
                  <a-button type="link" size="small" :disabled="actionsBlocked || !canUseDrama(record)" @click="openTranscode([record])">
                    转码
                  </a-button>
                  <ADropdown :disabled="actionsBlocked || !canUseDrama(record)" :trigger="['click']">
                    <a-button type="text" size="small" :aria-label="record.name + '的更多操作'" :disabled="actionsBlocked || !canUseDrama(record)">
                      <template #icon><EllipsisOutlined /></template>
                    </a-button>
                    <template #overlay>
                      <AMenu>
                        <AMenuItem key="materials" @click="openSupplement([record])">补图</AMenuItem>
                        <AMenuItem key="draft" @click="openDraft([record])">制作工程图</AMenuItem>
                      </AMenu>
                    </template>
                  </ADropdown>
                </a-space>
              </template>
            </a-table-column>
            <template #expandedRowRender="{ record }">
              <DramaEpisodeTable :drama-name="record.name" :episodes="record.episodes" />
            </template>
          </a-table>
        </div>
        <a-empty
          v-else-if="!production.busy"
          class="library-empty"
          :description="search.trim() ? '没有匹配的剧目' : production.library?.directory ? '工作目录中没有剧目子目录' : '选择工作目录后查看剧目'"
        />
        <div v-else class="library-empty" aria-hidden="true"></div>
        <nav v-if="visible.length" class="library-pagination" aria-label="剧目分页">
          <APagination
            v-model:current="dramaPage"
            :page-size="dramaPageSize"
            :total="visible.length"
            :show-total="(total) => `共 ${total} 部剧`"
            :show-size-changer="false"
            show-less-items
            size="small"
          />
          <a-select v-model:value="dramaPageSize" aria-label="每页剧目数" :options="dramaPageSizeOptions" size="small" />
        </nav>
      </a-spin>
    </section>
  </div>

  <MaterialsDialog v-if="supplement.length" :dramas="supplement" @close="supplement = []" />
</template>

<style scoped lang="scss">
.library-page {
  display: flex;
  flex-direction: column;
  height: 100%;

  > :not(.drama-library) { flex-shrink: 0; }
}

.library-masthead {
  align-items: center;
  min-height: 80px;
  margin-bottom: var(--sp-4);
  padding: var(--sp-3) var(--sp-5);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
  background-image: var(--overview-background, none);
}

.library-metrics {
  display: flex;
  align-items: stretch;
  flex-wrap: wrap;
  gap: var(--sp-3) var(--sp-5);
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
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
  box-shadow: var(--card-shadow);
}

.library-location {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--sp-3);
  flex-shrink: 0;
  padding: var(--sp-3) var(--sp-4);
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
.library-header h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}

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

.library-error {
  flex-shrink: 0;
  margin: var(--sp-3) var(--sp-4) 0;
}

.drama-library {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.library-header,
.library-selection {
  display: flex;
  flex-shrink: 0;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--sp-3);
  padding: var(--sp-4);
}

.library-search {
  width: min(100%, 260px);
}

.library-selection {
  padding-block: var(--sp-2);
  border-block: 1px solid var(--line);
  background: var(--signal-soft);
}

.library-selection-count {
  color: var(--ink-500);
  strong {
    color: var(--ink-900);
  }
}

.library-loading,
.library-loading :deep(.ant-spin-container) {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  min-height: 0;
}

.library-table-wrap {
  flex: 0 1 auto;
  min-height: 0;
  overflow: auto;
  scroll-padding-block-start: 40px;
  scrollbar-gutter: stable;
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

.library-table {
  --library-info-width: 104px;
  --library-actions-width: 126px;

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

  :deep(.ant-table-tbody > tr.ant-table-row-selected > td) {
    background: var(--signal-soft);
  }

  :deep(.ant-table-tbody > .ant-table-expanded-row > td.ant-table-cell) {
    padding: var(--sp-2) var(--sp-3) var(--sp-3) 40px;
    background: var(--surface-alt);
  }

  :deep(.ant-btn-link) { padding-inline: 2px; }

  small { display: block; }
}

.library-name-field {
  display: flex;
  gap: var(--sp-1);
  max-inline-size: 52rem;
  :deep(.ant-input) { flex: 1 1 0; min-width: 0; }
  :deep(.ant-btn) { flex-shrink: 0; }
}

.library-drama {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  max-width: 100%;
  min-width: 0;
  font-weight: 600;
  width: 100%;
  padding: var(--sp-1) 0;
  border: 0;
  background: transparent;
  color: var(--ink-900);
  cursor: pointer;
  text-align: left;
}

.library-unavailable-name {
  display: block;
  font-weight: 600;
}

.library-drama span:not(.anticon),
.library-unavailable-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.library-unavailable,
.library-table small {
  color: var(--ink-500);
  font-size: 12px;
}

.library-empty {
  flex: 0 1 auto;
  margin: 0;
  padding: var(--sp-6);
}

@media (min-width: 1800px) {
  .library-table {
    --library-info-width: 160px;
    --library-actions-width: 176px;
  }
}

@media (max-height: 760px) {
  .library-masthead { min-height: 62px; margin-bottom: var(--sp-3); padding-block: var(--sp-2); }
}
</style>
