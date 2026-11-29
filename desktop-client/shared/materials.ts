import type { OutputEpisodeSelection } from './production'
import type { StoryboardWorkflowOperations } from './storyboard-workflow'

export const materialLabels = {
  cost: '成本图',
  synopsis: '简介',
  storyboard: '过程图',
  poster: '海报',
  image_effects: '图像特效',
} as const

export const imageEffectTemplates = {
  felt_3d_polaroid: '毛毡 3D 拍立得',
  my_world: '像素世界',
  plastic_bubble_figure: '泡罩人偶',
  furry_dream_doll: '毛绒玩偶',
  micro_landscape_mini_world: '迷你世界玩偶',
} as const

export type MaterialKind = keyof typeof materialLabels
export type MaterialRunKind = MaterialKind | 'title' | 'shot_video'
export type MaterialMode = 'local' | 'ai'
export type PosterMode = 'auto' | 'text' | 'image'
export type ImageEffectTemplate = keyof typeof imageEffectTemplates

export interface MaterialOutput {
  id: string
  name: string
  directory: string
  episodes: string[]
}

export interface MaterialContext {
  dramaId: string
  title: string
  outputs: MaterialOutput[]
  standaloneOutput?: MaterialOutput
  synopsis?: { text: string; source: string; versionId?: string }
  qualifications?: string[]
  novel?: NovelAttribution
}

export interface MaterialPoster {
  image: string
  source: string
  versionId?: string
}

export type OverviewVersionKind = 'title' | 'synopsis' | 'poster'
export interface OverviewVersion {
  id: string
  label: string
  createdAt?: string
  text?: string
}
export interface OverviewVersions {
  current?: string
  items: OverviewVersion[]
}
export interface NovelAttribution {
  title: string
  author?: string
  evidence?: string
  notes?: string
}

export interface MaterialRequest {
  dramaId: string
  outputId?: string
  kind: MaterialKind | 'title'
  posterMode?: PosterMode
  effectTemplate?: ImageEffectTemplate
  episode?: string
}

export type StoryboardEpisodeState = 'working' | 'done' | 'failed'

export interface StoryboardEpisode {
  outputId: string
  episode: string
  state: StoryboardEpisodeState
  runId: string
  videos?: { completed: number; working: number; failed: number }
}

export interface StoryboardStill {
  atSeconds: number
  image?: string
}

export interface StoryboardShot extends StoryboardStill {
  beginSeconds?: number
  endSeconds?: number
  grid: StoryboardStill[]
  description: string
  scene?: string
  roles?: string
  prompt?: string
}

export interface StoryboardCharacter {
  /** Optional original reference portrait from a completed drama analysis. */
  reference?: string
  id: string
  name: string
  appearance: string
  wardrobe: string
}

export interface ShotNotes {
  description: string
  prompt: string
  dialogue: string
  sound: string
  characters: string[]
  checks: string[]
  selectedVideoId?: string
}

export interface StoryboardProject {
  revision: number
  script: string
  scripts?: Record<string, string>
  characters: StoryboardCharacter[]
  shots: Record<string, ShotNotes>
}

export interface StoryboardVideoQuote {
  id: string
  amount: number
  expiresAt: string
}

export interface MaterialRun {
  id: string
  dramaId: string
  kind: MaterialRunKind
  mode: MaterialMode
  state: 'working' | 'done' | 'partial' | 'failed'
  createdAt: string
  amount?: number
  settledAmount?: number
  billingUnit?: 'cny_micros'
  message?: string
  files?: string[]
  titles?: string[]
  directory?: string
  shot?: OutputEpisodeSelection & { index: number; duration: number; aspectRatio: string }
}

export interface MaterialOperations extends StoryboardWorkflowOperations {
  'controller/materials/inspect': [{ dramaId: string }, MaterialContext]
  'controller/materials/previewPoster': [{ dramaId: string; versionId?: string }, MaterialPoster | null]
  'controller/materials/overviewVersions': [{ dramaId: string; kind: OverviewVersionKind }, OverviewVersions]
  'controller/materials/selectOverviewVersion': [{ dramaId: string; kind: 'synopsis' | 'poster'; versionId: string }, true]
  'controller/materials/analyzeNovel': [{ dramaId: string }, NovelAttribution[]]
  'controller/materials/saveNovel': [{ dramaId: string; novel: NovelAttribution | null }, true]
  'controller/materials/searchNovel': [{ dramaId: string; clues?: string }, true]
  'controller/materials/openDramaDirectory': [{ dramaId: string }, true]
  'controller/materials/list': [{ dramaId: string; scope?: 'storyboard' }, MaterialRun[]]
  'controller/materials/start': [MaterialRequest, MaterialRun]
  'controller/materials/startRemakeTitle': [{ id: string; originalTitle: string }, MaterialRun]
  'controller/materials/check': [{ id: string }, MaterialRun]
  'controller/materials/open': [{ id: string }, true]
  'controller/materials/revealQualification': [{ dramaId: string; name: string }, true]
  'controller/materials/storyboardProgress': [{ dramaId: string }, StoryboardEpisode[]]
  'controller/materials/readStoryboard': [OutputEpisodeSelection, StoryboardShot[]]
  'controller/materials/getStoryboardProject': [{ dramaId: string }, StoryboardProject]
  'controller/materials/saveStoryboardProject': [{ dramaId: string; project: StoryboardProject }, StoryboardProject]
  'controller/materials/quoteShotVideo': [OutputEpisodeSelection & {
    index: number; prompt: string; duration: number; aspectRatio: string; useReference: boolean
  }, StoryboardVideoQuote]
  'controller/materials/confirmShotVideo': [{ id: string }, MaterialRun]
  'controller/materials/discardShotVideo': [{ id: string }, true]
  'controller/materials/previewShotVideo': [{ id: string }, string]
}

