export interface DramaEpisode {
  name: string
  bytes: number | null
}

export interface DramaSource {
  name: string
  episodes: DramaEpisode[]
  error?: string
}

export interface DramaLibrary {
  directory: string
  dramas: LibraryDrama[]
  scanError?: string
}

export interface LibraryDrama extends DramaSource {
  id: string
  outputTitle: string
  available: boolean
}

export type RemakeImportMode = 'directory' | 'files'
export interface RemakeImportSelection {
  id: string
  originalTitle: string
  firstEpisode: string
  episodeCount: number
  totalBytes: number
  mode: RemakeImportMode
}

export interface DramaDetail {
  directory: string
  drama: LibraryDrama
  outputs: DraftDrama[]
  checkedAt: string
}

export interface OutputEpisodeSelection {
  dramaId: string
  outputId: string
  episode: string
}

export interface SelectedDrama extends DramaSource {
  id?: string
  outputTitle: string
}

export const draftDefaultEpisodes = 4
export const draftMaxEpisodes = 6

export interface DraftDrama extends DramaSource {
  id: string
  sourceName?: string
  outputTitle?: string
}

export type ProductionKind = 'transcode' | 'draft'
export type ProductionState = 'waiting' | 'working' | 'succeeded' | 'partial' | 'failed'
export type TranscodePauseState = 'requested' | 'paused'
export type TranscodeControl = 'pause' | 'resume'

export interface ProductionEpisodeResult {
  name: string
  state: Exclude<ProductionState, 'partial'>
  message?: string
  output?: string
}

export interface ProductionDramaResult {
  id: string
  name: string
  state: ProductionState
  draftInputId?: string
  retryRunId?: string
  stage?: string
  message?: string
  episodes: ProductionEpisodeResult[]
}

export interface ProductionRun {
  id: string
  kind: ProductionKind
  state: ProductionState
  updatedAt: string
  pauseState?: TranscodePauseState
  dramas: ProductionDramaResult[]
}

export const productionStateLabels: Record<ProductionState, string> = {
  waiting: '排队中', working: '处理中', succeeded: '已完成', partial: '部分成功', failed: '失败',
}

export const productionStateColors: Record<ProductionState, string> = {
  waiting: 'default', working: 'processing', succeeded: 'success', partial: 'warning', failed: 'error',
}

const transcodePriority: Record<ProductionState, number> = {
  failed: 0, partial: 1, working: 2, waiting: 4, succeeded: 5,
}

export function transcodeOrder(state: ProductionState, pauseState?: TranscodePauseState): number {
  return state === 'working' && pauseState === 'paused' ? 3 : transcodePriority[state]
}

export function transcodeStateLabel(state: ProductionState, pauseState?: TranscodePauseState): string {
  if (state === 'working') return pauseState === 'requested' ? '正在暂停' : pauseState === 'paused' ? '已暂停' : '转码中'
  return state === 'waiting' ? '待转码' : productionStateLabels[state]
}

export function canRetryTranscode(drama: ProductionDramaResult): boolean {
  return !drama.retryRunId && (drama.state === 'failed' ||
    drama.state === 'partial' && drama.episodes.some(({ state }) => state === 'failed'))
}

const episodeProgressWeight: Record<ProductionEpisodeResult['state'], number> = {
  waiting: 0, working: 0.6, succeeded: 1, failed: 0,
}

/** 按分集状态估算进度；未生成分集清单的排队任务返回 0。 */
export function productionProgress(drama: ProductionDramaResult): number {
  if (!drama.episodes.length) return drama.state === 'succeeded' || drama.state === 'partial' ? 100 : 0
  const total = drama.episodes.reduce((sum, episode) => sum + episodeProgressWeight[episode.state], 0)
  return Math.min(100, Math.round(total / drama.episodes.length * 100))
}

export function runProgress(run: ProductionRun): number {
  if (!run.dramas.length) return 0
  return Math.round(run.dramas.reduce((sum, drama) => sum + productionProgress(drama), 0) / run.dramas.length)
}

export interface DraftTarget {
  executable: string | null
  version: string | null
  directory: string | null
  directorySource: 'configured' | 'detected' | 'default' | null
  directoryExists: boolean
}

export type DraftCloudCapability = 'erase' | 'speech_to_text'

export interface DraftCloudSelection {
  dramas: { id: string; episodes: string[] }[]
  deepProcessing: boolean
  speechToText: boolean
}

export interface DraftCloudQuote {
  id: string
  expiresAt: string
  lines: { capability: DraftCloudCapability; count: number; amount: number; unit: 'cny_micros' }[]
}

export interface MediaOperations {
  'controller/media/readLibrary': [undefined, DramaLibrary]
  'controller/media/listRemakeImports': [undefined, LibraryDrama[]]
  'controller/media/pickRemakeImport': [{ mode: RemakeImportMode }, RemakeImportSelection | null]
  'controller/media/discardRemakeImport': [{ id: string }, true]
  'controller/media/importRemakeFiles': [{ id: string; originalTitle: string; outputTitle: string }, LibraryDrama]
  'controller/media/addRemakeFiles': [{ dramaId: string }, LibraryDrama | null]
  'controller/media/openWorkDirectory': [undefined, true]
  'controller/media/pickWorkDirectory': [undefined, DramaLibrary | null]
  'controller/media/getDrama': [{ id: string }, DramaDetail | null]
  'controller/media/previewEpisode': [OutputEpisodeSelection, string]
  'controller/media/saveDramaTitle': [{ id: string; outputTitle: string; remember?: boolean }, true]
  'controller/jianying/findInputs': [undefined, DraftDrama[]]
  'controller/jianying/getTarget': [undefined, DraftTarget]
  'controller/jianying/rescanTarget': [undefined, DraftTarget]
  'controller/jianying/pickDraftDirectory': [undefined, DraftTarget | null]
  'controller/production/startTranscode': [{ dramas: { id: string; title: string }[] }, ProductionRun]
  'controller/production/controlTranscode': [{ id: string; action: TranscodeControl; dramaId?: string }, true]
  'controller/production/retryTranscode': [{ id: string; dramaId?: string }, ProductionRun]
  'controller/production/startDraft': [{ dramas: { id: string; episodes: string[] }[]; deepProcessing: boolean }, ProductionRun]
  'controller/production/quoteDraft': [DraftCloudSelection, DraftCloudQuote]
  'controller/production/startQuotedDraft': [{ id: string }, ProductionRun]
  'controller/production/discardDraftQuote': [{ id: string }, true]
  'controller/production/list': [undefined, ProductionRun[]]
  'controller/production/openOutput': [{ id: string; dramaId: string; episode: string }, true]
}
