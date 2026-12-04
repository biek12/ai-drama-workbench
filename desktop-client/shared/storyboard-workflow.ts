import type { OutputEpisodeSelection } from './production'
import type { DramaAnalysis, DramaAnalysisDialogue, DramaAnalysisMode, DramaAnalysisSegment, DramaScriptFormat } from './drama-analysis'
import type { StoryboardCharacter, StoryboardShot, StoryboardStill } from './materials'
import type { StylePreset, StyleVersion } from './style-presets'
import type { AssetTaskLog, ProjectSourceAsset } from './personal-assets'

export const storyboardOriginal = 'original'

export const storyboardStages = [
  ['source', '读取剧集'], ['cuts', '切镜与抽帧'], ['analysis', '剧情与画面分析'],
  ['script', '生成分集剧本'], ['characters', '整理角色与服装'], ['novel', '匹配小说原文'],
  ['prompts', '编排提示词'], ['generation', '生成镜头视频'], ['quality', '自动核验'], ['assembly', '合成预览'],
] as const
export type StoryboardStage = typeof storyboardStages[number][0]
export const pipelineStages = [
  ['adaptation', '生成改编剧本'], ['boards', '拆解改编分镜'], ['artwork', '生成人物 / 场景 / 道具'],
  ['stills', '生成分镜画面'], ['pipelineVideo', '生成分镜视频'], ['pipelineExport', '合成成片'],
] as const
export type PipelineStage = typeof pipelineStages[number][0]
export const whiteModelStage = ['whiteModel', '白模生成'] as const
export const sourceAssetStage = ['sourceAssets', '生成首版人物、场景与道具'] as const
export const whiteModelMaximumRounds = 3
export type WorkflowStage = StoryboardStage | PipelineStage | typeof whiteModelStage[0] | typeof sourceAssetStage[0]
export type WorkflowLimit = 'cuts' | 'script' | 'whiteModel' | PipelineStage
export function stagesThrough(through?: WorkflowLimit, autoSourceAssets?: boolean): WorkflowStage[] {
  const base = storyboardStages.map(([key]) => key)
  if (!through) return base
  if (through === 'cuts') return ['source', 'cuts']
  if (through === 'whiteModel') return ['whiteModel']
  const source = base.slice(0, base.indexOf('script') + 1)
  if (through === 'script') return autoSourceAssets ? [...source, sourceAssetStage[0]] : source
  if (through === 'adaptation') return [...source, through]
  if (through === 'boards') return [...source, 'adaptation', through]
  return [...source, 'adaptation', 'boards', ...(through === 'pipelineExport' ? ['pipelineVideo', through] as const : [through])]
}

export const pipelineVideoPresets = {
  detail: '高质量成片 · 情绪细节',
  motion: '动作优先 · 运镜连贯',
} as const
export interface PipelineVideoOptions {
  preset: keyof typeof pipelineVideoPresets
  duration: number
  dialogue: boolean
  continuity: boolean
}
export interface PipelineProject {
  title: string
  genre: string
  detectedGenre?: string
  ratio: '9:16' | '16:9' | '1:1'
  adaptationNotes: string
  video: PipelineVideoOptions
  stylePreset?: StylePreset
}
export interface SourceEpisodeFormat {
  episode: string
  width: number
  height: number
  ratio: string
  fps?: number
  seconds: number
  codec?: string
}
export const pipelineGenres = ['都市', '古装', '甜宠', '逆袭', '悬疑', '家庭', '奇幻', '科幻', '喜剧', '年代', '武侠'] as const
export type PipelineGenre = typeof pipelineGenres[number]

export function pipelineGenre(project: PipelineProject): string {
  const known = project.genre || project.detectedGenre
  if (known) return known
  const titleMarkers: [PipelineGenre, RegExp][] = [
    ['逆袭', /逆袭|龙婿|赘婿/], ['武侠', /武林|剑侠/], ['悬疑', /悬疑|悬案|迷案/],
    ['奇幻', /玄幻|仙侠|修仙/], ['科幻', /科幻|星际/], ['甜宠', /甜宠/],
    ['古装', /古装|宫斗/], ['年代', /年代剧|[七八九]十年代/], ['喜剧', /喜剧/],
  ]
  const matches = titleMarkers.filter(([, pattern]) => pattern.test(project.title))
  return matches.length === 1 ? matches[0]![0] : ''
}
export function newPipelineProject(title: string): PipelineProject {
  return { title, genre: '', ratio: '9:16', adaptationNotes: '',
    video: { preset: 'detail', duration: 5, dialogue: true, continuity: true } }
}
export interface PipelineAsset {
  id: string
  kind: '人物' | '场景' | '道具'
  name: string
  description: string
  /** Original name when the board uses a disambiguated label. */
  originName?: string
  image?: string
  /** Episode-local reference extracted by the drama analysis provider. */
  sourceImage?: string
}
export interface PipelineBoard {
  id: string
  description: string
  prompt: string
  dialogue: string
  assets: string[]
  image?: string
  video?: string
  videoPrompt?: string
  source?: { sceneId: string; shotId: string; startMs: number; endMs: number; actions: string[]; characterIds: string[] }
  edit?: AdaptationRowEdit
}
export interface AdaptationRowEdit {
  durationMs: number
  actionIndex: number
  description: string
  dialogue: string
  camera: string
  prompt: string
  issue: string
}
export interface PhysicalCuts {
  durationMs: number
  cuts: number[]
  confirmed: boolean
  subtitles: TimedDialogue[]
  /** Cut candidates supplied by the episode analysis and materialized locally. */
  fromAnalysis?: boolean
}
export const minimumShotMs = 100
export interface PipelineOutput {
  adaptation?: string
  adaptationSource?: { scriptHash: string; edited: boolean; changes: string[] }
  adaptationReview?: { round: 1 | 2; confirmed: boolean }
  boards: PipelineBoard[]
  assets: PipelineAsset[]
  videoOptions?: PipelineVideoOptions
  preview?: string
  exports: number
  stylePreset?: StylePreset
}
export type StageState = 'pending' | 'running' | 'done' | 'unavailable' | 'failed'
export type WorkflowState = 'idle' | 'queued' | 'running' | 'pausing' | 'paused' | 'failed' | 'done' | 'partial'
export function workflowInProgress(state?: WorkflowState): boolean {
  return state === 'queued' || state === 'running' || state === 'pausing'
}
export const workflowLabels: Record<WorkflowState, string> = {
  idle: '尚未开始', queued: '排队中', running: '自动生成中', pausing: '正在保存进度', paused: '已暂停',
  failed: '处理失败', done: '已完成', partial: '已生成预览 · 有待处理项',
}
export type StoryboardStyle = string
export type WhiteModelMode = 'local' | 'ai'
export interface WhiteModelRunOptions { mode: WhiteModelMode; shotId?: string }
export interface WhiteModelResult {
  version: string
  mode: WhiteModelMode
  reviewed: boolean
  camera: string
  blocking: string
  warnings: string[]
  video?: string
  comparison?: string
}
export interface WhiteModelRuntimeStatus {
  supported: boolean
  analyzer: boolean
  blender: boolean
  installing: boolean
  version: string
}
export const qualityLabels = ['角色一致', '服装统一', '手部正常', '光影连贯', '质感真实', '无穿模畸变'] as const
export interface WorkflowShot extends StoryboardShot {
  id: string
  analysisPrompt?: string
  location?: string
  startsScene?: boolean
  viewsMatchFrames?: boolean
  genreHint?: PipelineGenre
  sourceLook?: { style?: string; color?: string; lighting?: string }
  scale?: string
  angle?: string
  camera?: string
  dialogue?: string
  ambience?: string
  bgm?: string
  /** Provider evidence joined to this physical cut by time overlap. */
  dramaEvidence?: { sceneId: string; sceneTitle?: string; plot?: string; segmentIds: string[]; actions: string[];
    camera?: DramaAnalysisSegment['camera']; visual?: DramaAnalysisSegment['visual']; image?: string }
  characters: string[]
  /** Named props observed in the source shot when using per-shot visual analysis. */
  observedProps?: { name: string; description: string }[]
  characterEvidence?: { characterId: string; frame?: number; wardrobe: string }[]
  sourceClip?: string
  whiteModel?: WhiteModelResult
  whiteModelError?: string
  views: string[]
  novel?: { text: string; source: string; similarity: number }
  video?: { id: string; url?: string; duration: number; width: number; height: number; fps: number; frames?: number }
  generatedGrid?: StoryboardStill[]
  quality?: { technical: boolean; screened?: boolean; message: string; checks: Partial<Record<typeof qualityLabels[number], boolean>>; consistency?: number }
}

export type DialogueKind = 'sidecar' | 'embedded' | 'ocr' | 'local_speech' | 'cloud_speech' | 'drama_analysis'
export interface TimedDialogue {
  startMs: number; endMs: number; text: string; kind?: DialogueKind
  evidence?: Pick<DramaAnalysisDialogue, 'id' | 'speaker' | 'speakerId' | 'emotion' | 'emotionId' | 'voice' | 'translated' | 'delivery'>
}
export interface EpisodeAnalysisImport {
  canvasId: string
  /** Presence indicates references have been stored with the episode, outside the library. */
  sourceCatalog?: boolean
}
export interface ReverseAssetReference {
  id: string
  name: string
  mention: string
  aliases?: string[]
}
export interface ReverseShotCard {
  id: string
  startMs: number
  endMs: number
  shotId?: string
  image?: string
  clip?: string
  people: (ReverseAssetReference & { appearance?: string; wardrobe?: string })[]
  props: ReverseAssetReference[]
  action: string
  camera: string[]
  visual: string[]
  sound?: string
  dialogue: TimedDialogue[]
}
export interface ReverseSceneCards {
  id: string
  title?: string
  atmosphere?: string
  asset?: ReverseAssetReference
  shots: ReverseShotCard[]
}
export interface ReverseScript {
  sourceHash?: string
  dialogueSource: { kind: DialogueKind | 'mixed' | 'unavailable'; label: string; speechDevice?: 'cuda' | 'cpu' }
  scenes: { id: string; location: string; shotIds: string[]; title?: string; plot?: string }[]
  cues: (TimedDialogue & { shotIds: string[]; primaryShotId: string })[]
  cards?: ReverseSceneCards[]
  cardsVersion?: number
}

export interface ReverseTaskProgress {
  phase?: 'dialogue' | 'organizing' | 'clips'
  cutsTotal?: number
  analyzedShots: number
  sceneCount?: number
  dialogueCount?: number
  clipsReady?: number
  clipsTotal?: number
}

export interface SourceAssetProgress {
  phase: 'waiting' | 'catalog' | 'character' | 'reuse' | 'quote' | 'queued' | 'generating' | 'finished'
  total?: number
  processed: number
  failed: number
  imagesReady: number
  imagesFailed: number
  current?: string
  items?: SourceAssetTaskItem[]
  logs?: AssetTaskLog[]
}

export interface SourceAssetTaskItem {
  id: string
  parentId?: string
  kind: ProjectSourceAsset['kind']
  name: string
  state: 'pending' | 'processing' | 'done' | 'failed'
  detail?: string
  jobId?: string
}

export interface StoryboardWorkflow extends OutputEpisodeSelection {
  id: string
  revision: number
  state: WorkflowState
  queuePosition?: number
  through?: WorkflowLimit
  style: StoryboardStyle
  stylePreset?: StylePreset
  /** 单位与材料报价一致：人民币微元。 */
  budget: number
  reserved: number
  autoSourceAssets?: boolean
  sourceAssetProgress?: SourceAssetProgress
  createdAt: string
  updatedAt: string
  stages: { key: WorkflowStage; label: string; state: StageState; message?: string }[]
  shots: WorkflowShot[]
  characters: StoryboardCharacter[]
  script: string
  reverseScript?: ReverseScript
  dramaAnalysis?: DramaAnalysis
  analysisImport?: EpisodeAnalysisImport
  /** Last observed state of a submitted episode analysis. */
  cloudState?: 'verifying_source' | 'matching' | 'uploading' | 'queued' | 'running' | 'cached' | 'volc_queued' | 'volc_running' | 'volc_archiving' | 'downloading'
  analysisMode?: DramaAnalysisMode
  physicalCuts?: PhysicalCuts
  whiteModelMode?: WhiteModelMode
  preview?: string
  pipeline?: PipelineOutput
  error?: string
}
export interface StoryboardWorkflowOperations {
  'controller/materials/listWorkflows': [{ dramaId?: string; assetDetails?: { dramaId: string; episode: string } }, WorkflowSummary[]]
  'controller/materials/readWorkflow': [OutputEpisodeSelection & { prepareReverseClips?: boolean }, StoryboardWorkflow | null]
  'controller/materials/startWorkflow': [OutputEpisodeSelection & { style: StoryboardStyle; budget?: number; through?: WorkflowLimit; restart?: boolean; transcribe?: boolean; whiteModel?: WhiteModelRunOptions;
    analysisMode?: DramaAnalysisMode; scriptFormat?: DramaScriptFormat; autoSourceAssets?: boolean }, StoryboardWorkflow]
  'controller/materials/controlWorkflow': [OutputEpisodeSelection & { action: 'pause' | 'resume' | 'retry'; through?: WorkflowLimit }, StoryboardWorkflow]
  'controller/materials/savePhysicalCuts': [OutputEpisodeSelection & { revision: number; cuts?: number[] }, StoryboardWorkflow]
  'controller/materials/whiteModelRuntime': [undefined, WhiteModelRuntimeStatus]
  'controller/materials/whiteModelPrice': [undefined, number]
  'controller/materials/installWhiteModelRuntime': [{ source: 'download' | 'archive' }, WhiteModelRuntimeStatus | null]
  'controller/materials/reviewWhiteModel': [OutputEpisodeSelection & { shotId: string; version: string }, StoryboardWorkflow]
  'controller/materials/exportWhiteModel': [OutputEpisodeSelection & { shotId: string; version: string }, boolean]
  'controller/materials/saveAdaptationReview': [OutputEpisodeSelection & { revision: number; rows: AdaptationRowEdit[]; confirm: boolean; feedback?: string }, StoryboardWorkflow]
  'controller/materials/readPipelineProject': [{ dramaId: string }, PipelineProject]
  'controller/materials/sourceEpisodeFormats': [{ dramaId: string }, SourceEpisodeFormat[]]
  'controller/materials/listPipelineTitles': [undefined, Record<string, string>]
  'controller/materials/savePipelineProject': [{ dramaId: string; project: PipelineProject; styleSelection?: StyleVersion }, PipelineProject]
  'controller/materials/exportPipelineVideo': [OutputEpisodeSelection, number | null]
  'controller/materials/exportDramaAnalysis': [OutputEpisodeSelection, boolean]
}
export type WorkflowSummary = OutputEpisodeSelection & Pick<StoryboardWorkflow, 'state' | 'updatedAt'> & {
  projectTitle?: string
  reverseProgress?: ReverseTaskProgress
  sourceAssetProgress?: SourceAssetProgress
  sourceProfile?: { genre?: PipelineGenre; look: string[] }
  cloudState?: StoryboardWorkflow['cloudState']
  queuePosition?: number
  stage?: string
  shotCount: number
  reverseShotCount?: number
  physicalCuts?: { confirmed: boolean; totalShots?: number }
  whiteModels?: { generated: number; reviewed: number; aiGenerated: number }
  characterCount?: number
  generated: number
  scriptReady?: boolean
  scriptLength?: number
  analysisMode?: DramaAnalysisMode
  analysisImport?: EpisodeAnalysisImport
  style?: StoryboardStyle
  through?: WorkflowLimit
  budget?: number
  autoSourceAssets?: boolean
  error?: string
  stageStates?: Partial<Record<WorkflowStage, StageState>>
  stageMessages?: Partial<Record<WorkflowStage, string>>
  pipeline?: { adapted: boolean; scriptLength?: number; boards: number; assets: number; images: number; artwork: number; videos: number; preview: boolean; exports: number; style?: StyleVersion & { name: string }; adaptationReview?: PipelineOutput['adaptationReview'] }
}

export function summarizeWorkflow(value: StoryboardWorkflow): WorkflowSummary {
  const { dramaId, outputId, episode, state, updatedAt, stages, shots, pipeline, through, budget, style, error } = value
  return { dramaId, outputId, episode, state, queuePosition: value.queuePosition, updatedAt, through, budget, style, error, analysisMode: value.analysisMode,
    autoSourceAssets: value.autoSourceAssets, sourceAssetProgress: value.sourceAssetProgress &&
      { ...value.sourceAssetProgress, items: undefined, logs: undefined },
    cloudState: value.cloudState, analysisImport: value.analysisImport,
    shotCount: shots.length, reverseShotCount: value.reverseScript?.cards?.reduce((total, scene) => total + scene.shots.length, 0),
    generated: shots.filter((shot) => shot.video).length,
    physicalCuts: value.physicalCuts && { confirmed: value.physicalCuts.confirmed, totalShots: value.physicalCuts.cuts.length + 1 },
    characterCount: value.characters.length,
    whiteModels: value.physicalCuts && { generated: shots.filter(({ whiteModel }) => whiteModel).length,
      reviewed: shots.filter(({ whiteModel }) => whiteModel?.reviewed).length,
      aiGenerated: shots.filter(({ whiteModel }) => whiteModel?.mode === 'ai').length },
    scriptReady: stages.some(({ key, state }) => key === 'script' && state === 'done'),
    scriptLength: value.script.length,
    stage: stages.find((stage) => stage.state === 'running' || stage.state === 'failed')?.label,
    stageStates: Object.fromEntries(stages.map(({ key, state }) => [key, state])),
    stageMessages: Object.fromEntries(stages.flatMap(({ key, message }) => message ? [[key, message]] : [])),
    pipeline: pipeline && { adapted: !!pipeline.adaptation, scriptLength: pipeline.adaptation?.length, boards: pipeline.boards.length, assets: pipeline.assets.length,
      images: pipeline.boards.filter((board) => board.image).length, artwork: pipeline.assets.filter((asset) => asset.image).length,
      videos: pipeline.boards.filter((board) => board.video).length, preview: !!pipeline.preview, exports: pipeline.exports,
      adaptationReview: pipeline.adaptationReview,
      style: pipeline.stylePreset && { id: pipeline.stylePreset.id, name: pipeline.stylePreset.name, version: pipeline.stylePreset.version } },
  }
}

export function newStoryboardWorkflow(selection: OutputEpisodeSelection, id: string, style: StoryboardStyle, budget: number): StoryboardWorkflow {
  const now = new Date().toISOString()
  return { ...selection, id, revision: 0, style, budget, reserved: 0, state: 'idle', createdAt: now, updatedAt: now,
    stages: [...storyboardStages, ...pipelineStages, whiteModelStage, sourceAssetStage].map(([key, label]) => ({ key, label, state: 'pending' })), shots: [], characters: [], script: '' }
}
