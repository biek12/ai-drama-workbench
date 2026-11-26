export const assetKinds = {
  person: { label: '人物', angles: ['正面', '侧面', '背面'], review: '核对脸部、体型、服饰和配件' },
  scene: { label: '场景', angles: ['正向机位', '反向机位', '俯视布局'], review: '核对空间布局、门窗和固定陈设' },
  costume: { label: '服饰', angles: ['正面', '侧面', '背面'], review: '核对版型、颜色、材质和纹样' },
  face: { label: '人脸参考', angles: ['正面', '左侧', '右侧'], review: '核对五官、发际线与脸型' },
} as const

export type AssetKind = keyof typeof assetKinds
export type AssetAngle = 0 | 1 | 2
export type AssetImageSlot = AssetAngle | 'portrait'
export type AssetGenerationMode = 'views' | 'portrait'
export interface AssetVersion { id: string; version: number }
export interface AssetDraft { kind: AssetKind; name: string; description: string }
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
}
export interface AssetDetail extends PersonalAsset { views: (string | null)[]; portrait?: string }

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
}
export interface AssetBindingChange extends AssetVersion {
  dramaId: string
  roleName?: string
  replaces?: AssetVersion
}

export const assetRoleKey = (name: string) => name.trim().normalize('NFKC').toLowerCase()
export const assetBindingKey = ({ kind, roleName, asset }: ProjectAssetBinding) =>
  roleName ? 'person:' + assetRoleKey(roleName) : kind + ':' + asset.id
export interface AssetComposition {
  dramaId: string
  roleName: string
  face: AssetVersion
  costume: AssetVersion
}
export interface AssetGeneration {
  id: string
  name: string
  state: 'quoted' | 'working' | 'succeeded' | 'failed' | 'canceled'
  amount: number
  expiresAt: string
  error?: string
  result?: AssetVersion
  mode?: AssetGenerationMode
  target?: AssetVersion
}

export interface AssetOperations {
  'controller/assets/list': [null, { assets: PersonalAsset[]; jobs: AssetGeneration[] }]
  'controller/assets/read': [{ id: string; version?: number }, AssetDetail]
  'controller/assets/create': [AssetDraft, AssetDetail]
  'controller/assets/edit': [AssetVersion & Pick<AssetDraft, 'name' | 'description'>, AssetDetail]
  'controller/assets/quotePolish': [AssetDraft, AssetPolishQuote]
  'controller/assets/polish': [AssetPolishQuote, AssetPolishResult]
  'controller/assets/discardPolish': [AssetPolishQuote, true]
  'controller/assets/importView': [AssetVersion & { angle: AssetImageSlot | 'sheet' }, AssetDetail | null]
  'controller/assets/review': [AssetVersion, AssetDetail]
  'controller/assets/bind': [AssetBindingChange, ProjectAssetBinding]
  'controller/assets/bindings': [{ dramaId: string }, ProjectAssetBinding[]]
  'controller/assets/usage': [{ id: string }, ProjectAssetBinding[]]
  'controller/assets/unbind': [ProjectAssetBinding, boolean]
  'controller/assets/quote': [{ asset: AssetVersion; mode?: AssetGenerationMode } | { composition: AssetComposition }, AssetGeneration]
  'controller/assets/submit': [{ id: string }, AssetGeneration]
  'controller/assets/check': [{ id: string }, AssetGeneration]
  'controller/assets/cancel': [{ id: string }, AssetGeneration]
}
