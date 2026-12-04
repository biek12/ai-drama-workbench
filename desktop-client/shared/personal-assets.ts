import type { DramaAnalysisMode, DramaAnalysisPerson, DramaPersonAppearance } from './drama-analysis'

export const assetKinds = {
  person: { label: '人物', angles: ['正面', '侧面', '背面'], review: '核对脸部、体型、服饰和配件' },
  scene: { label: '场景', angles: ['正向机位', '反向机位', '俯视布局'], review: '核对空间布局、门窗和固定陈设' },
  costume: { label: '服饰', angles: ['正面', '侧面', '背面'], review: '核对版型、颜色、材质和纹样' },
  prop: { label: '道具', angles: ['正面', '侧面', '背面'], review: '核对物件的形状、材质和细节' },
  face: { label: '人脸参考', angles: ['正面', '左侧', '右侧'], review: '核对五官、发际线与脸型' },
} as const

export type AssetKind = keyof typeof assetKinds
export type AssetAngle = 0 | 1 | 2
export type AssetImageSlot = AssetAngle | 'portrait'
export type AssetGenerationMode = 'views' | 'portrait'
export interface AssetVersion { id: string; version: number }
export interface AssetDraft { kind: AssetKind; name: string; description: string }

export function personThreeViewPrompt(draft: Pick<AssetDraft, 'name' | 'description'>, reference = '',
  style?: { medium: string; texture: string }) {
  return [
    '为同一角色制作一张全身三视图。恰好三个等高、等距的全身像从左到右单行排列：正面直视镜头、九十度侧面、正背面。',
    '三个人像的脸、服装、发型和体态一致，头到脚完整可见，双脚在同一水平线上，手臂自然垂下。统一纯白背景，无分格、字幕、水印或无关文字。',
    '保留参考画面的写实或动画风格。参考图用来核对身份和装造，按三视图要求重新构图。',
    reference,
    style?.medium && '表现媒介：' + style.medium,
    style?.texture && '人物和服饰质感：' + style.texture,
    '对象：' + draft.name,
    draft.description && '外形与本套装造：' + draft.description,
  ].filter(Boolean).join('\n')
}
export interface AssetPolishQuote { taskId: string; quoteId: string; amount: number; expiresAt: string }
export type AssetPolishResult = { state: 'working' } | { state: 'failed'; message?: string } | { state: 'succeeded'; description: string }
export interface PersonalAsset extends AssetDraft, AssetVersion {
  reviewed: boolean
  viewCount: number
  cover?: string
  hasPortrait?: boolean
  updatedAt: string
  projectId?: string
  roleName?: string
  sources?: { face: AssetVersion & { name: string }; costume: AssetVersion & { name: string } }
  originalSource?: AssetSourceSelection & { episode: string }
  projectSource?: ProjectAssetOrigin
}
export interface AssetPersonProfile extends Pick<DramaAnalysisPerson, 'names' | 'aliases' | 'gender' | 'age' | 'actor' |
  'description' | 'appearance' | 'wardrobe' | 'position' | 'expression' | 'microExpression' | 'action' | 'presence'> {
  appearances: (Omit<DramaPersonAppearance, 'personId'> & { startMs: number; endMs: number; episode?: string })[]
  voices: { description?: string; emotion?: string; delivery?: string }[]
  episodeNotes?: { episode: string; description: string }[]
}
export interface CharacterLookEvidence { episode: string; scene?: string; startMs: number; endMs: number }
export interface CharacterGenerationSettings { identity: string; wardrobe: string }
export interface CharacterAnalysis {
  identity: string
  role: string
  uncertainties: string
  looks: { name: string; wardrobe: string; shots: string[]; reference: string }[]
}
export interface CharacterAnalysisJob {
  id: string
  state: 'quoted' | 'working' | 'succeeded' | 'failed' | 'canceled'
  amount: number
  expiresAt: string
  error?: string
}
export interface AssetOriginalReference {
  kind: 'face' | 'frame'
  startMs?: number
  endMs?: number
}
export interface AssetDetail extends PersonalAsset {
  views: (string | null)[]
  portrait?: string
}
export interface AssetSourceSelection {
  canvasId: string
  sourceId: string
  stateId?: string
}
export interface ProjectSourceState {
  selection: AssetSourceSelection
  label: string
  episode: string
  startMs?: number
  endMs?: number
  evidence?: CharacterLookEvidence[]
}
export interface ProjectSourceAsset {
  id: string
  kind: 'person' | 'scene' | 'prop'
  name: string
  scope: 'project' | 'episode'
  episodes: string[]
  selection: AssetSourceSelection
  states: ProjectSourceState[]
  analysisJob?: CharacterAnalysisJob
}
export interface ProjectAssetOrigin {
  id: string
  stateId?: string
  scope: 'project' | 'episode'
  episode: string
  startMs?: number
  endMs?: number
  look?: string
  evidence?: CharacterLookEvidence[]
}
export interface OriginalAsset extends AssetDraft {
  id: string
  analysisSource: { provider: DramaAnalysisMode; episode: string }
  state?: { id: string; label: string; startMs?: number; endMs?: number }
  profile?: AssetPersonProfile
  characterSettings?: CharacterGenerationSettings
  characterAnalysis?: Pick<CharacterAnalysis, 'role' | 'uncertainties'>
  originalReferences: (AssetOriginalReference & { url: string })[]
  generated?: AssetVersion
  generation?: AssetGeneration
}

export function assetSummary(detail: AssetDetail): PersonalAsset {
  const summary: PersonalAsset & Partial<Pick<AssetDetail, 'views' | 'portrait'>> = { ...detail }
  delete summary.views
  delete summary.portrait
  return summary
}
export interface ProjectAssetBinding {
  dramaId: string
  asset: AssetVersion
  kind: Exclude<AssetKind, 'face'>
  name: string
  roleName?: string
  cover?: string
  projectSource?: ProjectAssetOrigin
}
export interface AssetBindingChange extends AssetVersion {
  dramaId: string
  roleName?: string
  replaces?: AssetVersion
}

export const assetRoleKey = (name: string) => name.trim().normalize('NFKC').toLowerCase()
export const assetBindingKey = ({ kind, roleName, asset, projectSource }: ProjectAssetBinding) =>
  projectSource?.stateId ? 'state:' + projectSource.stateId : roleName ? 'person:' + assetRoleKey(roleName)
    : kind + ':' + (projectSource?.id ?? asset.id)
export interface AssetComposition {
  dramaId: string
  roleName: string
  face: AssetVersion
  costume: AssetVersion
}
export interface AssetTaskLog {
  at: string
  message: string
  item?: string
  error?: boolean
}

export interface AssetGeneration {
  logs?: AssetTaskLog[]
  kind?: AssetKind
  updatedAt?: string
  id: string
  name: string
  state: 'quoted' | 'working' | 'awaiting_review' | 'succeeded' | 'failed' | 'canceled'
  amount: number
  expiresAt: string
  error?: string
  result?: AssetVersion
  mode?: AssetGenerationMode
  target?: AssetVersion
  original?: AssetSourceSelection
  projectSource?: ProjectAssetOrigin
  projectId?: string
  reviewRequired?: boolean
  description?: string
  characterSettings?: CharacterGenerationSettings
  progress?: 'queued' | 'running' | 'reconciling'
  replacedCandidate?: string
  regenerateFrom?: string
}

export interface AssetOperations {
  'controller/assets/list': [null, { assets: PersonalAsset[]; jobs: AssetGeneration[] }]
  'controller/assets/read': [{ id: string; version?: number }, AssetDetail]
  'controller/assets/create': [AssetDraft, AssetDetail]
  'controller/assets/edit': [AssetVersion & Pick<AssetDraft, 'name' | 'description'>, AssetDetail]
  'controller/assets/promote': [AssetVersion, AssetDetail]
  'controller/assets/quotePolish': [AssetDraft, AssetPolishQuote]
  'controller/assets/polish': [AssetPolishQuote, AssetPolishResult]
  'controller/assets/discardPolish': [AssetPolishQuote, true]
  'controller/assets/importView': [AssetVersion & { angle: AssetImageSlot | 'sheet' }, AssetDetail | null]
  'controller/assets/review': [AssetVersion, AssetDetail]
  'controller/assets/bind': [AssetBindingChange, ProjectAssetBinding]
  'controller/assets/bindings': [{ dramaId: string }, ProjectAssetBinding[]]
  'controller/assets/usage': [{ id: string }, ProjectAssetBinding[]]
  'controller/assets/unbind': [ProjectAssetBinding, boolean]
  'controller/assets/quote': [{ asset: AssetVersion; mode?: AssetGenerationMode } | { composition: AssetComposition } |
    { original: AssetSourceSelection & { description?: string; characterSettings?: CharacterGenerationSettings }; reviewRequired?: boolean; regenerate?: string }, AssetGeneration]
  'controller/assets/projectJobs': [{ dramaId?: string }, AssetGeneration[]]
  'controller/assets/quoteCharacterAnalysis': [{ dramaId: string; roleId: string }, CharacterAnalysisJob]
  'controller/assets/updateCharacterAnalysis': [{ id: string; action: 'submit' | 'check' | 'cancel' }, CharacterAnalysisJob]
  'controller/assets/candidate': [{ id: string }, string[]]
  'controller/assets/acceptCandidate': [{ id: string }, AssetGeneration]
  'controller/assets/submit': [{ id: string }, AssetGeneration]
  'controller/assets/check': [{ id: string }, AssetGeneration]
  'controller/assets/cancel': [{ id: string }, AssetGeneration]
}
