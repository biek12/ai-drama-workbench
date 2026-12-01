<script setup lang="ts">
import { Collapse as ACollapse, Drawer as ADrawer, Popconfirm as APopconfirm } from 'ant-design-vue'
import { computed, ref, watch } from 'vue'
import { dramaProviderNames, type DramaAnalysisMode, type EpisodeReverseOptions } from '../../../../shared/drama-analysis'
import { workflowInProgress, type WorkflowSummary } from '../../../../shared/storyboard-workflow'
import EpisodeReverseDetails from './EpisodeReverseDetails.vue'

const props = defineProps<{
  open: boolean
  demo: boolean
  busy: boolean
  view: 'script' | 'assets'
  scriptRevision: number
  initialEpisode?: string
  rows: { episode: { name: string }; run?: WorkflowSummary }[]
}>()
const emit = defineEmits<{
  close: []
  run: [episodes: string[], options: EpisodeReverseOptions, restart?: boolean]
  control: [run: WorkflowSummary, action: 'pause' | 'resume' | 'retry']
  edit: [run: WorkflowSummary]
  export: [run: WorkflowSummary]
}>()
const ACollapsePanel = ACollapse.Panel

const expanded = ref<string[]>([])
const mode = ref<DramaAnalysisMode>(props.demo ? 'frames' : 'volc')
const modes = (Object.entries(dramaProviderNames) as [DramaAnalysisMode, string][]).map(([value, label]) => ({ value, label }))
const budget = ref<number | undefined>(10)
const transcribe = ref(false)
const instructions = ref('')
const example = ref('')
const pending = computed(() => props.rows.filter(({ run }) => !run?.scriptReady && !workflowInProgress(run?.state) &&
  !(run?.through === 'script' && (run.state === 'failed' || run.state === 'paused'))).map(({ episode }) => episode.name))
const validBudget = computed(() => typeof budget.value === 'number' && Number.isFinite(budget.value) && budget.value >= .01 && budget.value <= 10000)

watch(() => props.open, (open) => {
  if (open && props.initialEpisode) expanded.value = [props.initialEpisode]
}, { immediate: true })

function status(run?: WorkflowSummary) {
  if (run?.scriptReady) return { text: '已完成', color: 'green' }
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
  if (props.busy || !validBudget.value || !episodes.length) return
  const format = mode.value === 'volc' && (instructions.value.trim() || example.value.trim())
    ? { instructions: instructions.value.trim() || undefined, example: example.value.trim() || undefined } : undefined
  emit('run', episodes, { mode: mode.value, budget: Math.round(budget.value! * 1_000_000),
    transcribe: mode.value === 'frames' ? transcribe.value : undefined, format }, restart)
}
</script>

<template>
  <ADrawer :open="open" :title="view === 'script' ? '剧本反推' : '人物、道具与场景'" width="min(920px, 100vw)"
    :destroy-on-close="true" @close="emit('close')">
    <template v-if="view === 'script' && rows.length">
      <div class="reverse-toolbar">
        <a-space wrap>
          <a-select v-if="!demo" v-model:value="mode" :options="modes" aria-label="反推方式" :disabled="busy" />
          <a-input-number v-model:value="budget" :min="0.01" :max="10000" :precision="2" addon-after="元/集" aria-label="每集预算" />
          <a-button v-if="pending.length" :loading="busy" :disabled="!validBudget" type="primary" @click="start(pending)">反推待处理（{{ pending.length }} 集）</a-button>
        </a-space>
        <details v-if="!demo && mode === 'volc'">
          <summary>剧本格式</summary>
          <a-space direction="vertical" class="reverse-options">
            <a-textarea v-model:value="instructions" :maxlength="4096" :rows="2" aria-label="排版要求" placeholder="排版要求" />
            <a-textarea v-model:value="example" :maxlength="16384" :rows="2" aria-label="版式样例" placeholder="版式样例" />
          </a-space>
        </details>
        <a-checkbox v-else-if="!demo && mode === 'frames'" v-model:checked="transcribe">允许云端对白转写</a-checkbox>
      </div>
    </template>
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
            <a-button v-else-if="run?.through === 'script' && run.state === 'failed'" size="small" :disabled="busy" @click="emit('control', run, 'retry')">重试</a-button>
            <a-button v-else-if="run?.through === 'script' && run.state === 'paused' && !run.scriptReady" size="small" :disabled="busy" @click="emit('control', run, 'resume')">继续</a-button>
            <APopconfirm v-else-if="run?.scriptReady && !workflowInProgress(run.state)" title="重新反推会更新后续处理结果" ok-text="重新反推" cancel-text="取消"
              @confirm="start([episode.name], true)">
              <a-button size="small" :disabled="busy || !validBudget">重新反推</a-button>
            </APopconfirm>
            <a-button v-else-if="!workflowInProgress(run?.state)" size="small" :disabled="busy || !validBudget"
              @click="start([episode.name])">反推本集</a-button>
          </a-space>
        </template>
        <EpisodeReverseDetails v-if="run?.scriptReady && expanded.includes(episode.name)" :run="run" :view="view" :script-revision="scriptRevision"
          @edit="emit('edit', run)" @export="emit('export', run)" />
        <a-alert v-else-if="run?.through === 'script' && run.error" type="error" show-icon :message="run.error" />
        <p v-else>反推完成后可查看本集剧本和原片素材。</p>
      </ACollapsePanel>
    </ACollapse>
  </ADrawer>
</template>

<style scoped lang="scss">
.reverse-toolbar {
  display: grid;
  gap: var(--sp-2);
  margin-bottom: var(--sp-3);
}

.reverse-options {
  display: flex;
  margin-top: var(--sp-2);
}

summary {
  cursor: pointer;
}
</style>
