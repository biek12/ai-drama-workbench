<script setup lang="ts">
import { computed } from 'vue'
import { assetKinds, type AssetGeneration } from '../../../../../shared/personal-assets'
import { storyboardStages, type WorkflowSummary } from '../../../../../shared/storyboard-workflow'
import { reverseStep, sourceAssetStep } from './remake-task-progress'
import AssetTaskActivity from './AssetTaskActivity.vue'

const props = defineProps<{ kind: 'reverse' | 'source-assets'; label: string; color: string; workflow?: WorkflowSummary; job?: AssetGeneration;
  relatedJobs: AssetGeneration[] }>()
const reverseStages = storyboardStages.slice(0, storyboardStages.findIndex(([key]) => key === 'script') + 1)
const stageLabels = { pending: '待处理', running: '处理中', done: '已完成', unavailable: '部分可用', failed: '失败' }
const stageColors = { pending: 'default', running: 'processing', done: 'success', unavailable: 'warning', failed: 'error' }
const reverse = computed(() => props.workflow?.reverseProgress)
const assets = computed(() => props.workflow?.sourceAssetProgress)
const problem = computed(() => props.job ? props.job.error : props.kind === 'source-assets'
  ? props.workflow?.stageMessages?.sourceAssets || (props.workflow?.through === 'script' && props.workflow.stageStates?.sourceAssets === 'failed' ? props.workflow.error : undefined)
  : props.workflow?.through === 'script' && !props.workflow.scriptReady ? props.workflow.error : undefined)
</script>

<template>
  <a-card class="workbench-panel">
    <a-alert v-if="problem" type="warning" show-icon :message="problem" class="task-problem" />
    <a-descriptions :column="1" size="small" bordered>
      <a-descriptions-item label="任务状态"><a-tag :color="color">{{ label }}</a-tag></a-descriptions-item>
      <template v-if="job">
        <a-descriptions-item v-if="job.kind" label="素材类型">{{ assetKinds[job.kind].label }}</a-descriptions-item>
        <a-descriptions-item v-if="job.projectSource?.episode" label="参考分集">{{ job.projectSource.episode }}</a-descriptions-item>
        <a-descriptions-item v-if="job.projectSource?.look" label="装造">{{ job.projectSource.look }}</a-descriptions-item>
        <a-descriptions-item label="生图进度">
          {{ job.state === 'working' ? job.progress === 'queued' ? '已提交，等待生图' : '云端正在生成图片' :
            job.state === 'awaiting_review' ? '图片已生成，等待验收' : job.state === 'succeeded' ? '图片已生成并入库' : label }}
        </a-descriptions-item>
        <a-descriptions-item v-if="job.description" label="生成设定">{{ job.description }}</a-descriptions-item>
      </template>
      <template v-else-if="workflow && kind === 'reverse'">
        <a-descriptions-item label="当前环节">{{ reverseStep(workflow) }}</a-descriptions-item>
        <a-descriptions-item v-if="reverse?.cutsTotal || workflow.physicalCuts?.totalShots" label="切镜与抽帧">
          {{ workflow.shotCount }} / {{ reverse?.cutsTotal ?? workflow.physicalCuts?.totalShots }} 镜
        </a-descriptions-item>
        <a-descriptions-item v-if="reverse && workflow.shotCount" label="画面分析">{{ reverse.analyzedShots }} / {{ workflow.shotCount }} 镜</a-descriptions-item>
        <a-descriptions-item v-if="reverse?.sceneCount !== undefined" label="剧情整理">
          {{ reverse.sceneCount }} 个场次 · {{ reverse.dialogueCount ?? 0 }} 条对白
        </a-descriptions-item>
        <a-descriptions-item v-if="reverse?.clipsTotal" label="分镜预览">{{ reverse.clipsReady }} / {{ reverse.clipsTotal }} 镜</a-descriptions-item>
      </template>
      <template v-else-if="workflow">
        <a-descriptions-item label="当前环节">{{ sourceAssetStep(workflow) }}</a-descriptions-item>
        <a-descriptions-item v-if="assets?.total !== undefined" label="素材清单">
          已处理 {{ assets.processed }} / {{ assets.total }} 项<template v-if="assets.failed">，{{ assets.failed }} 项待重试或补充</template>
        </a-descriptions-item>
        <a-descriptions-item v-if="assets?.total !== undefined" label="生图结果">
          {{ assets.imagesReady }} 项已就绪<template v-if="assets.imagesFailed">，{{ assets.imagesFailed }} 项生成失败</template>
        </a-descriptions-item>
      </template>
    </a-descriptions>
    <a-list v-if="workflow && kind === 'reverse'" :data-source="reverseStages" class="task-stages">
      <template #renderItem="{ item }">
        <a-list-item>
          <a-list-item-meta :title="item[1]" :description="workflow.stageMessages?.[item[0] as typeof reverseStages[number][0]]" />
          <template #actions>
            <a-tag :color="stageColors[workflow.stageStates?.[item[0] as typeof reverseStages[number][0]] ?? 'pending']">
              {{ stageLabels[workflow.stageStates?.[item[0] as typeof reverseStages[number][0]] ?? 'pending'] }}
            </a-tag>
          </template>
        </a-list-item>
      </template>
    </a-list>
  </a-card>
  <AssetTaskActivity v-if="kind === 'source-assets'" :key="job?.id ?? workflow?.dramaId + ':' + workflow?.episode"
    :progress="assets" :job="job" :related-jobs="relatedJobs" :waiting="!!workflow && !workflow.scriptReady" />
</template>

<style scoped>
.task-problem { margin-bottom: var(--sp-3); white-space: pre-line; }
.task-stages { margin-top: var(--sp-3); }
</style>
