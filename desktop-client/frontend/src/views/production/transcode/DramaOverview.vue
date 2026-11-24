<script setup lang="ts">
import { BookOutlined, CopyOutlined, FileProtectOutlined, FolderOpenOutlined, FundOutlined, PictureOutlined, ReloadOutlined } from '@ant-design/icons-vue'
import { Tooltip } from 'ant-design-vue'
import { computed } from 'vue'
import type { MaterialContext, MaterialKind, MaterialPoster, MaterialRun, OverviewVersionKind } from '../../../../../shared/materials'
import type { DramaDetail } from '../../../../../shared/production'

const props = defineProps<{
  detail: DramaDetail
  context?: MaterialContext
  runs: MaterialRun[]
  poster?: MaterialPoster | null
  posterLoading: boolean
}>()
const emit = defineEmits<{
  generate: [kind: MaterialKind | 'title']; versions: [kind: OverviewVersionKind]; open: [id: string]; reveal: [name: string]
  openDirectory: []; copyDirectory: [path: string]; novel: []
}>()
const source = computed(() => props.detail.drama)
const title = computed(() => source.value.outputTitle.trim() || source.value.name)
const readable = computed(() => source.value.available && !source.value.error
  ? source.value.episodes.filter(({ bytes }) => bytes !== null).length : 0)
const directory = computed(() => props.detail.directory.replace(/[\\/]$/, '') + (props.detail.directory.includes('\\') ? '\\' : '/') + source.value.name)
const cost = computed(() => props.runs.find((run) => run.kind === 'cost' && run.state === 'done' && run.files?.length))
const posterGenerated = computed(() => props.runs.some((run) => run.kind === 'poster' && run.state === 'done'))

function generating(kind: MaterialKind | 'title') {
  return props.runs.some((run) => run.kind === kind && run.state === 'working')
}
</script>

<template>
  <section class="overview" aria-label="剧目概览">
    <div class="overview-main">
      <div class="overview-cover">
        <div class="poster-frame" :class="{ 'poster-placeholder': !poster }" :aria-busy="posterLoading">
          <img v-if="poster" :src="poster.image" :alt="title + '的海报'" :title="poster.source" />
          <div v-else class="poster-empty">
            <PictureOutlined aria-hidden="true" />
            <span>{{ posterLoading ? '正在读取海报' : '暂无海报' }}</span>
          </div>
        </div>
        <div class="poster-actions">
          <a-button @click="emit('generate', 'poster')">
            {{ generating('poster') ? '查看进度' : poster || posterGenerated ? '重新生成海报' : '生成海报' }}
          </a-button>
          <a-button type="link" aria-label="海报历史" @click="emit('versions', 'poster')">历史</a-button>
        </div>
      </div>

      <div class="overview-copy">
        <header class="overview-heading">
          <h1>{{ title }}</h1>
          <a-button size="small" @click="emit('generate', 'title')">
            <template #icon><ReloadOutlined /></template>
            {{ generating('title') ? '查看剧名生成进度' : '重新生成剧名' }}
          </a-button>
          <a-button type="link" size="small" aria-label="剧名历史" @click="emit('versions', 'title')">历史</a-button>
        </header>
        <p class="overview-meta">
          <span>{{ source.episodes.length }} 集</span>
          <span v-if="title !== source.name">原剧名 {{ source.name }}</span>
          <span v-if="readable !== source.episodes.length || !source.available">{{ source.error || `可读取 ${readable} 集` }}</span>
        </p>
        <section class="synopsis">
          <header>
            <h2>剧情简介</h2>
            <a-button type="link" size="small" @click="emit('generate', 'synopsis')">
              {{ generating('synopsis') ? '查看简介生成进度' : context?.synopsis ? '重新生成简介' : '生成简介' }}
            </a-button>
            <a-button type="link" size="small" aria-label="简介历史" @click="emit('versions', 'synopsis')">历史</a-button>
          </header>
          <p v-if="context?.synopsis" class="synopsis-text">{{ context.synopsis.text }}</p>
          <p v-else class="overview-muted">暂无剧情简介</p>
        </section>
      </div>
    </div>

    <aside class="overview-resources" aria-label="剧目资料">
      <div class="overview-resource">
        <BookOutlined aria-hidden="true" />
        <div>
          <div class="resource-heading">
            <h2>原小说</h2>
            <a-button type="link" size="small" @click="emit('novel')">{{ context?.novel ? '查看或编辑' : '分析原小说' }}</a-button>
          </div>
          <p v-if="context?.novel" class="overview-muted">《{{ context.novel.title }}》{{ context.novel.author ? ' · ' + context.novel.author : '' }}</p>
          <p v-else class="overview-muted">尚未确认原著</p>
        </div>
      </div>
      <div class="overview-resource">
        <FundOutlined aria-hidden="true" />
        <div>
          <h2>财务成本报表</h2>
          <a-button v-if="cost" type="link" size="small" @click="emit('open', cost.id)">打开成果目录</a-button>
          <a-button v-else type="link" size="small" @click="emit('generate', 'cost')">
            {{ generating('cost') ? '查看生成进度' : '生成成本图' }}
          </a-button>
        </div>
      </div>
      <div class="overview-resource">
        <FileProtectOutlined aria-hidden="true" />
        <div>
          <h2>资质与授权</h2>
          <div v-if="context?.qualifications?.length" class="qualifications">
            <a-button v-for="name in context.qualifications" :key="name" type="link" size="small" :title="name"
              @click="emit('reveal', name)">{{ name }}</a-button>
          </div>
          <p v-else class="overview-muted">暂无资质文件</p>
        </div>
      </div>
      <div class="overview-resource">
        <FolderOpenOutlined aria-hidden="true" />
        <div>
          <div class="resource-heading">
            <h2>素材目录</h2>
            <a-button type="link" size="small" @click="emit('openDirectory')">打开目录</a-button>
          </div>
          <div class="resource-path">
            <Tooltip :title="directory" :trigger="['hover', 'focus']" overlay-class-name="overview-path-tooltip">
              <span class="overview-path overview-muted" tabindex="0">{{ directory }}</span>
            </Tooltip>
            <Tooltip title="复制目录">
              <a-button class="copy-path" type="text" size="small" aria-label="复制目录" @click="emit('copyDirectory', directory)"><CopyOutlined /></a-button>
            </Tooltip>
          </div>
        </div>
      </div>
    </aside>
  </section>
</template>

<style scoped>
.overview {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(152px, 20%);
  align-items: start;
  gap: clamp(14px, 2vw, 28px);
  padding: clamp(16px, 2vw, 28px);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  box-shadow: var(--card-shadow);
}

.overview-main {
  display: grid;
  grid-template-columns: clamp(136px, 14vw, 196px) minmax(0, 1fr);
  gap: clamp(16px, 2.5vw, 36px);
}

.overview-cover { display: grid; align-content: start; gap: var(--sp-3); }
.poster-actions { display: flex; gap: var(--sp-1); align-items: center; }
.poster-actions > :first-child { flex: 1; padding-inline: var(--sp-2); }
.poster-actions > :last-child { padding-inline: var(--sp-1); }
.overview-copy { min-width: 0; }
.poster-frame {
  aspect-ratio: 2 / 3;
  overflow: hidden;
  border-radius: var(--radius-md);
  background: var(--surface-alt);
}
.poster-frame img { display: block; width: 100%; height: 100%; object-fit: contain; }
.poster-placeholder { background-image: var(--overview-background, none); }
.poster-empty { display: grid; place-content: center; justify-items: center; gap: var(--sp-2); height: 100%; color: var(--ink-500); }
.poster-empty .anticon { font-size: 30px; color: var(--ink-400); }

.overview-heading, .synopsis header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--sp-2) var(--sp-3);
}
.overview-heading h1 {
  margin: 0;
  color: var(--ink-900);
  font-size: clamp(23px, 2vw, 36px);
  font-weight: 700;
  letter-spacing: -0.015em;
  line-height: 1.2;
  overflow-wrap: anywhere;
}
.overview-meta { display: flex; flex-wrap: wrap; gap: var(--sp-1) var(--sp-4); margin: var(--sp-3) 0 var(--sp-6); color: var(--ink-500); }
.synopsis h2 { margin: 0; font-size: 16px; }
.synopsis p { margin: var(--sp-2) 0 0; }
.synopsis-text {
  max-inline-size: 66ch;
  max-block-size: 16.5em;
  overflow: auto;
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.overview-resources {
  display: grid;
  gap: var(--sp-5);
  min-width: 0;
  padding: var(--sp-1) 0 0 var(--sp-3);
  border-inline-start: 1px solid var(--line);
}
.overview-resource { display: flex; gap: var(--sp-2); min-width: 0; align-items: baseline; }
.overview-resource > .anticon { color: var(--ink-500); }
.overview-resource > div { min-width: 0; flex: 1; }
.overview-resource h2 { margin: 0 0 var(--sp-1); font-size: 13px; }
.overview-muted { margin: 0; color: var(--ink-500); }
.resource-heading, .resource-path { display: flex; align-items: center; gap: var(--sp-2); }
.resource-heading { flex-wrap: wrap; }
.resource-heading h2 { margin: 0; }
.resource-path { min-height: 24px; }
.overview-path { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.overview-resource p { overflow-wrap: anywhere; }
.resource-path .copy-path { flex: 0 0 24px; opacity: 0; }
.resource-path:is(:hover, :focus-within) .copy-path { opacity: 1; }
:global(.overview-path-tooltip .ant-tooltip-inner) { overflow-wrap: anywhere; }
@media (hover: none) { .resource-path .copy-path { opacity: 1; } }
.overview-resource :deep(.ant-btn) { padding-inline: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.qualifications { display: flex; flex-wrap: wrap; gap: 0 var(--sp-2); }

@media (max-width: 1030px) {
  .overview-main { gap: var(--sp-3); }
  .overview-resources { padding-inline-start: var(--sp-2); }
}
@media (max-width: 760px) {
  .overview { grid-template-columns: minmax(0, 1fr) minmax(140px, 30%); }
  .overview-main { grid-template-columns: 1fr; }
  .overview-cover { width: min(100%, 180px); }
}
@media (max-width: 500px) {
  .overview { grid-template-columns: 1fr; }
  .overview-resources { border-inline-start: 0; padding-inline-start: 0; }
}
</style>
