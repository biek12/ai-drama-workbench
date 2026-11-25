import type { OutputEpisodeSelection } from './production'
import type { StoryboardCharacter, StoryboardShot, StoryboardStill } from './materials'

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
export type WorkflowStage = StoryboardStage | PipelineStage
export type WorkflowLimit = 'script' | PipelineStage
export function stagesThrough(through?: WorkflowLimit): WorkflowStage[] {
  const base = storyboardStages.map(([key]) => key)
  if (!through) return base
  const source = base.slice(0, base.indexOf('script') + 1)
  if (through === 'script') return source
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
    video: { preset: 'detail', duration: 12, dialogue: true, continuity: true } }
}
export interface PipelineAsset {
  id: string
  kind: '人物' | '场景' | '道具'
  name: string
  description: string
  image?: string
}
export interface PipelineBoard {
  id: string
  description: string
  prompt: string
  dialogue: string
  assets: string[]
  image?: string
  video?: string
}
export interface PipelineOutput {
  adaptation?: string
  boards: PipelineBoard[]
  assets: PipelineAsset[]
  videoOptions?: PipelineVideoOptions
  preview?: string
  exports: number
}
export type StageState = 'pending' | 'running' | 'done' | 'unavailable' | 'failed'
export type WorkflowState = 'idle' | 'running' | 'pausing' | 'paused' | 'failed' | 'done' | 'partial'
export const workflowLabels: Record<WorkflowState, string> = {
  idle: '尚未开始', running: '自动生成中', pausing: '正在保存进度', paused: '已暂停',
  failed: '处理失败', done: '已完成', partial: '已生成预览 · 有待处理项',
}
export const storyboardStyles = {
  source: { label: '跟随原剧', prompt: '保持参考画面的时代、材质、色彩与照明风格。' },
  period: { label: '古装写实', prompt: '古装真人短剧，真实布料、皮肤、木石材质，符合场景时代的服装与道具，自然电影光影。' },
  urban: { label: '都市写实', prompt: '当代都市真人短剧，真实皮肤与生活材质，自然照明，现代服饰与建筑。' },
  animation: { label: '三维动画', prompt: '统一三维动画角色造型、服装材质与场景渲染，连贯电影照明。' },
  anime: { label: '二维动漫', prompt: '统一二维动漫线稿、上色和人物设定，保持服装结构与场景色彩连续。' },
} as const
export type StoryboardStyle = keyof typeof storyboardStyles
export const qualityLabels = ['角色一致', '服装统一', '手部正常', '光影连贯', '质感真实', '无穿模畸变'] as const
export interface WorkflowShot extends StoryboardShot {
  id: string
  genreHint?: PipelineGenre
  scale?: string
  angle?: string
  camera?: string
  dialogue?: string
  ambience?: string
  bgm?: string
  characters: string[]
  views: string[]
  novel?: { text: string; source: string; similarity: number }
  video?: { id: string; url?: string; duration: number; width: number; height: number; fps: number; frames?: number }
  generatedGrid?: StoryboardStill[]
  quality?: { technical: boolean; screened?: boolean; message: string; checks: Partial<Record<typeof qualityLabels[number], boolean>>; consistency?: number }
}
export interface StoryboardWorkflow extends OutputEpisodeSelection {
  id: string
  revision: number
  state: WorkflowState
  through?: WorkflowLimit
  style: StoryboardStyle
  /** 单位与材料报价一致：人民币微元。 */
  budget: number
  reserved: number
  createdAt: string
  updatedAt: string
  stages: { key: WorkflowStage; label: string; state: StageState; message?: string }[]
  shots: WorkflowShot[]
  characters: StoryboardCharacter[]
  script: string
  preview?: string
  pipeline?: PipelineOutput
  error?: string
}
export interface StoryboardWorkflowOperations {
  'controller/materials/listWorkflows': [{ dramaId: string }, WorkflowSummary[]]
  'controller/materials/readWorkflow': [OutputEpisodeSelection, StoryboardWorkflow | null]
  'controller/materials/startWorkflow': [OutputEpisodeSelection & { style: StoryboardStyle; budget: number; through?: WorkflowLimit; restart?: boolean }, StoryboardWorkflow]
  'controller/materials/controlWorkflow': [OutputEpisodeSelection & { action: 'pause' | 'resume' | 'retry'; through?: WorkflowLimit }, StoryboardWorkflow]
  'controller/materials/readPipelineProject': [{ dramaId: string }, PipelineProject]
  'controller/materials/listPipelineTitles': [undefined, Record<string, string>]
  'controller/materials/savePipelineProject': [{ dramaId: string; project: PipelineProject }, PipelineProject]
  'controller/materials/exportPipelineVideo': [OutputEpisodeSelection, number | null]
}
export type WorkflowSummary = OutputEpisodeSelection & Pick<StoryboardWorkflow, 'state' | 'updatedAt'> & {
  stage?: string
  shotCount: number
  generated: number
  scriptReady?: boolean
  scriptLength?: number
  style?: StoryboardStyle
  through?: WorkflowLimit
  budget?: number
  error?: string
  stageStates?: Partial<Record<WorkflowStage, StageState>>
  pipeline?: { adapted: boolean; scriptLength?: number; boards: number; assets: number; images: number; artwork: number; videos: number; preview: boolean; exports: number }
}

export function summarizeWorkflow(value: StoryboardWorkflow): WorkflowSummary {
  const { dramaId, outputId, episode, state, updatedAt, stages, shots, pipeline, through, budget, style, error } = value
  return { dramaId, outputId, episode, state, updatedAt, through, budget, style, error,
    shotCount: shots.length, generated: shots.filter((shot) => shot.video).length,
    scriptReady: stages.some(({ key, state }) => key === 'script' && state === 'done'),
    scriptLength: value.script.length,
    stage: stages.find((stage) => stage.state === 'running' || stage.state === 'failed')?.label,
    stageStates: Object.fromEntries(stages.map(({ key, state }) => [key, state])),
    pipeline: pipeline && { adapted: !!pipeline.adaptation, scriptLength: pipeline.adaptation?.length, boards: pipeline.boards.length, assets: pipeline.assets.length,
      images: pipeline.boards.filter((board) => board.image).length, artwork: pipeline.assets.filter((asset) => asset.image).length,
      videos: pipeline.boards.filter((board) => board.video).length, preview: !!pipeline.preview, exports: pipeline.exports },
  }
}

export function newStoryboardWorkflow(selection: OutputEpisodeSelection, id: string, style: StoryboardStyle, budget: number): StoryboardWorkflow {
  const now = new Date().toISOString()
  return { ...selection, id, revision: 0, style, budget, reserved: 0, state: 'idle', createdAt: now, updatedAt: now,
    stages: [...storyboardStages, ...pipelineStages].map(([key, label]) => ({ key, label, state: 'pending' })), shots: [], characters: [], script: '' }
}
