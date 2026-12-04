import type { SourceAssetProgress, WorkflowSummary } from '../../../../../shared/storyboard-workflow'

const cloudLabels: Record<NonNullable<WorkflowSummary['cloudState']>, string> = {
  verifying_source: '校验原片', matching: '查找已有剧情解析', uploading: '上传原片',
  queued: '剧情解析排队中', running: '云端剧情解析中', cached: '读取已缓存的剧情解析',
  volc_queued: '火山剧情解析排队中', volc_running: '火山剧情解析中',
  volc_archiving: '归档云端剧情解析', downloading: '下载剧情解析结果',
}

const reverseLabels = { dialogue: '整理对白', organizing: '整理场次和剧本', clips: '生成分镜预览' }
const assetLabels: Record<SourceAssetProgress['phase'], string> = {
  waiting: '等待同剧其他素材任务', catalog: '整理本集素材清单', character: '分析人物与装造',
  reuse: '复用已生成素材', quote: '准备参考图并获取生图报价', queued: '生图排队中', generating: '正在生图', finished: '素材处理结束',
}

export function reverseStep(run: WorkflowSummary) {
  if (run.scriptReady) return '剧本已完成'
  if (run.state === 'queued') return run.queuePosition ? `排队第 ${run.queuePosition} 位` : '等待排队'
  if (run.cloudState) return cloudLabels[run.cloudState]
  const phase = run.reverseProgress?.phase
  return phase ? reverseLabels[phase] : run.stage || '准备原片'
}

export function sourceAssetStep(run: WorkflowSummary) {
  if (!run.scriptReady) return '等待剧本反推'
  const progress = run.sourceAssetProgress
  if (progress) return [assetLabels[progress.phase], progress.current].filter(Boolean).join(' · ')
  return run.stageStates?.sourceAssets === 'done' ? '素材已生成' : '等待开始生成素材'
}
