<script setup lang="ts">
import { Collapse as ACollapse, Drawer as ADrawer, Popconfirm as APopconfirm } from 'ant-design-vue'
import { computed, ref, watch } from 'vue'
import { workflowInProgress, type WorkflowSummary } from '../../../../shared/storyboard-workflow'
import EpisodeReverseDetails from './EpisodeReverseDetails.vue'

const open = defineModel<boolean>('open', { required: true })
const props = defineProps<{
  busy: boolean
  demo: boolean
  view: 'script' | 'assets'
  scriptRevision: number
  initialEpisode?: string
  rows: { episode: { name: string }; run?: WorkflowSummary }[]
}>()
const emit = defineEmits<{
  run: [episodes: string[], restart: boolean]
  control: [run: WorkflowSummary, action: 'pause' | 'resume' | 'retry']
  edit: [run: WorkflowSummary]
  export: [run: WorkflowSummary]
}>()
const ACollapsePanel = ACollapse.Panel

const expanded = ref<string[]>([])
const pending = computed(() => props.rows.filter(({ run }) => !run?.scriptReady && !workflowInProgress(run?.state) &&
  !(run?.through === 'script' && (run.state === 'failed' || run.state === 'paused'))).map(({ episode }) => episode.name))
const canBackfill = (run?: WorkflowSummary) => !props.demo && !!run?.scriptReady && !workflowInProgress(run.state) &&
  run.stageStates?.sourceAssets !== 'done' && !(run.through === 'script' && run.state === 'paused' && run.autoSourceAssets)
const backfill = computed(() => props.rows.filter(({ run }) => canBackfill(run)).map(({ episode }) => episode.name))
const queuedEpisodes = computed(() => [...pending.value, ...backfill.value])

watch(open, (visible) => {
  if (visible && props.initialEpisode) expanded.value = [props.initialEpisode]
}, { immediate: true })

function status(run?: WorkflowSummary) {
  if (run?.scriptReady) {
    const assets = run.stageStates?.sourceAssets
    if (assets === 'done') return { text: '剧本与首版素材已生成', color: 'success' }
    if (run.through === 'script') {
      if (run.state === 'paused' && run.autoSourceAssets) return { text: '素材生成已暂停', color: 'warning' }
      if (assets === 'failed') return { text: '剧本已完成 · 素材待处理', color: 'error' }
      if (run.autoSourceAssets && workflowInProgress(run.state)) return { text: '剧本已完成 · 正在处理首版素材', color: 'processing' }
    }
    return { text: '剧本已完成', color: 'success' }
  }
  if (run?.through !== 'script') return { text: '待反推' }
  if (run.state === 'failed') return { text: '失败', color: 'error' }
  if (run.state === 'paused') return { text: '已暂停', color: 'warning' }
  if (run.state === 'queued') return { text: run.queuePosition ? '排队第 ' + run.queuePosition + ' 位' : '排队中', color: 'processing' }
  if (run.state === 'pausing') return { text: '正在暂停', color: 'processing' }
  const cloud = run.cloudState
  const preparing = run.physicalCuts?.totalShots ? `本地切镜 ${run.shotCount}/${run.physicalCuts.totalShots}` : '准备原片'
  const text = cloud === 'verifying_source' ? '校验原片' : cloud === 'matching' ? '查找已有解析' : cloud === 'uploading' ? '上传原片'
    : cloud === 'cached' ? '读取缓存' : cloud === 'downloading' ? '下载结果'
    : cloud === 'volc_archiving' ? '归档结果' : cloud === 'queued' || cloud === 'volc_queued' ? '云端排队'
      : cloud ? '云端解析' : run.stage === '切镜与抽帧' ? preparing : run.stage || '反推中'
  return { text, color: 'processing' }
}

function start(episodes: string[], restart = false) {
  if (props.busy || !episodes.length) return
  emit('run', episodes, restart)
}
</script>

<template>
  <ADrawer v-model:open="open" :title="view === 'script' ? '剧本反推' : '人物、道具与场景'" width="min(920px, 100vw)"
    root-class-name="episode-reverse-drawer" :destroy-on-close="true">
    <div v-if="view === 'script'" class="reverse-toolbar">
      <a-button v-if="queuedEpisodes.length" :loading="busy" type="primary" @click="start(queuedEpisodes)">
        {{ demo ? '反推待处理' : pending.length ? '反推并生成素材' : '补生成首版素材' }}（{{ queuedEpisodes.length }} 集）
      </a-button>
    </div>
    <a-empty v-if="!rows.length" description="请先添加剧集" />
    <ACollapse v-else v-model:active-key="expanded">
      <ACollapsePanel v-for="({ episode, run }, index) in rows" :key="episode.name">
        <template #header>
          <a-space wrap>
            <strong>第 {{ index + 1 }} 集</strong>
            <span>{{ episode.name }}</span>
            <a-tag :color="status(run).color">{{ status(run).text }}</a-tag>
          </a-space>
        </template>
        <template v-if="view === 'script'" #extra>
          <a-space wrap @click.stop>
            <a-button v-if="run?.through === 'script' && workflowInProgress(run.state)" size="small" :disabled="busy || run.state === 'pausing'" @click="emit('control', run, 'pause')">暂停</a-button>
            <a-button v-else-if="run?.through === 'script' && run.state === 'failed' && !run.scriptReady" size="small" :disabled="busy" @click="emit('control', run, 'retry')">重试反推</a-button>
            <a-button v-else-if="run?.through === 'script' && run.state === 'paused' && (!run.scriptReady || run.autoSourceAssets)" size="small" :disabled="busy" @click="emit('control', run, 'resume')">继续</a-button>
            <a-button v-else-if="canBackfill(run)"
              size="small" :disabled="busy" @click="start([episode.name])">补生成首版素材</a-button>
            <APopconfirm v-else-if="run?.scriptReady && !workflowInProgress(run.state)" title="重新反推会更新后续处理结果" ok-text="重新反推" cancel-text="取消"
              @confirm="start([episode.name], true)">
              <a-button size="small" :disabled="busy">重新反推</a-button>
            </APopconfirm>
            <a-button v-else-if="!workflowInProgress(run?.state)" size="small" :disabled="busy"
              @click="start([episode.name])">{{ demo ? '反推本集' : '反推并生成素材' }}</a-button>
          </a-space>
        </template>
        <a-alert v-if="run?.stageStates?.sourceAssets === 'failed' && run.error" class="reverse-failure" type="warning" show-icon :message="run.error" />
        <EpisodeReverseDetails v-if="run?.scriptReady && expanded.includes(episode.name)" :run="run" :view="view" :script-revision="scriptRevision"
          @edit="emit('edit', run)" @export="emit('export', run)" />
        <a-alert v-else-if="run?.through === 'script' && run.error" type="error" show-icon :message="run.error" />
        <p v-else>反推完成后可查看本集剧本和原片素材。</p>
      </ACollapsePanel>
    </ACollapse>
  </ADrawer>
</template>

<style scoped lang="scss">
/* The drawer and its mask cover the Electron title bar's draggable area. */
:global(.episode-reverse-drawer.ant-drawer-open) {
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.reverse-toolbar {
  margin-bottom: var(--sp-3);
}
.reverse-failure { margin-bottom: var(--sp-3); white-space: pre-line; }
</style>
