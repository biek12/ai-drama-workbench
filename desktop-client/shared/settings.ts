export const transcodePresets = [
  { value: 'standard', label: '标准 1080p · H.264' },
  { value: 'source', label: '保持原始分辨率 · H.264' },
] as const

export const videoProcessingModes = [
  { value: 'software', label: 'CPU 软件处理' },
  { value: 'hardware', label: '硬件优先（不可用时回退 CPU）' },
] as const

export type VideoProcessingMode = (typeof videoProcessingModes)[number]['value']

export const directoryLabels = {
  workDir: '默认工作目录',
  outputDir: '默认输出目录',
  draftDir: '剪映草稿目录',
} as const

export type DirectoryField = keyof typeof directoryLabels
export const maxStoryboardConcurrency = 4

export interface Preferences {
  workDir: string
  outputDir: string
  draftDir: string
  preset: (typeof transcodePresets)[number]['value']
  videoDecoding: VideoProcessingMode
  videoEncoding: VideoProcessingMode
  concurrency: number
  storyboardConcurrency: number
  episodeSeconds: number
  ultra: boolean
  deepProcessing: boolean
  aiIntro: boolean
  aiNotice: boolean
  burnTitle: boolean
  costImage: boolean
  processImage: boolean
  poster: boolean
}

export const defaultPreferences: Preferences = {
  workDir: '',
  outputDir: '',
  draftDir: '',
  preset: 'standard',
  videoDecoding: 'software',
  videoEncoding: 'software',
  concurrency: 1,
  storyboardConcurrency: 1,
  episodeSeconds: 55,
  ultra: false,
  deepProcessing: false,
  aiIntro: false,
  aiNotice: false,
  burnTitle: false,
  costImage: false,
  processImage: false,
  poster: false,
}

export const imageLimit = 5 * 1024 * 1024
export const imageEdgeLimit = 2048

export type ImageSlot = 'seal' | 'signature'

export interface ReportProfile {
  revision: number
  subject: string
  seal: string | null
  signature: string | null
}

export interface PreferenceSnapshot {
  revision: number
  values: Preferences
}

export interface IPCResult<T> {
  data?: T
  error?: { message: string; code?: string }
  request_id: string
}

export interface UpdateStatus {
  available: boolean
  latestVersion: string
  required: boolean
  releaseNotes: string
}

export interface SettingsOperations {
  'controller/settings/get': [undefined, PreferenceSnapshot]
  'controller/settings/update': [{ expectedRevision: number; values: Preferences }, PreferenceSnapshot]
  'controller/fs/pickDirectory': [{ field: DirectoryField; current: string }, string | null]
  'controller/settings/getReportProfile': [undefined, ReportProfile]
  'controller/settings/updateReportProfile': [
    { expectedRevision: number; subject?: string; image?: { slot: ImageSlot; png: Uint8Array | null } },
    ReportProfile,
  ]
  'controller/settings/previewCleanup': [undefined, { id: string; bytes: number }]
  'controller/settings/executeCleanup': [{ id: string; confirmed: true }, { remainingBytes: number }]
  'controller/app/version': [undefined, string]
  'controller/app/checkUpdate': [undefined, UpdateStatus]
  'controller/settings/aiBalance': [undefined, { available: number }]
  'controller/settings/openRecharge': [undefined, true]
}
