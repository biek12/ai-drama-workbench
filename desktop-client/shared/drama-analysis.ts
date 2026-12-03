/** Services selectable for the reverse-script stage. The cloud options send the original video. */
export type DramaAnalysisProvider = 'volc' | 'aliyun'
export type DramaAnalysisMode = 'frames' | DramaAnalysisProvider

export interface DramaScriptFormat {
  instructions?: string
  example?: string
}

export interface DramaAnalysisDialogue {
  id: string
  /** Episode-local milliseconds, including leading silence. */
  startMs: number
  endMs: number
  text: string
  speaker?: string
  speakerId?: string
  emotion?: string
  emotionId?: string
  voice?: string
  secondary?: string
  toneOnly?: boolean | null
  /** Provider dialogue classification, for example spoken dialogue or inner monologue. */
  delivery?: string
  translated?: string
  /** Original indices and timecodes, including the provider's concatenated timeline. */
  source?: { videoId?: string; videoIndex?: number; firstSegment?: number; lastSegment?: number;
    startTimecode?: string; endTimecode?: string; videoStartTimecode?: string; videoEndTimecode?: string;
    globalStartMs?: number; globalEndMs?: number }
}

export interface DramaAnalysisPerson {
  id: string
  name: string
  aliases?: string[]
  description?: string
  appearance?: string
  wardrobe?: string
  gender?: string
  age?: string
  actor?: string
  position?: string
  expression?: string
  microExpression?: string
  action?: string
  images: string[]
  names?: { name: string; type?: string; language?: string }[]
  faces?: { image: string; startMs?: number; endMs?: number }[]
  /** Sources where the provider identified this role. */
  presence?: ('episode' | 'scene' | 'segment' | 'voice')[]
}

export interface DramaPersonAppearance {
  personId: string
  description?: string
  appearance?: string
  wardrobe?: string
  position?: string
  expression?: string
  microExpression?: string
  action?: string
  speaking?: boolean
  speakingRate?: string
  anthropomorphized?: boolean
}

export interface DramaAnalysisSegment {
  id: string
  /** Episode-local milliseconds, used to join the original physical cuts. */
  startMs: number
  endMs: number
  description?: string
  audio?: string
  prompt?: string
  image?: string
  characterIds: string[]
  appearances?: DramaPersonAppearance[]
  /** Provider source identity and bounds on the concatenated timeline. */
  source?: { videoId?: string; globalStartMs?: number; globalEndMs?: number }
  camera?: { angle?: string; height?: string; direction?: string; lens?: string; scale?: string; movement?: string }
  visual?: { blur?: string; color?: string; style?: string; lighting?: string }
}

export interface DramaAnalysisScene {
  id: string
  title?: string
  location?: string
  description?: string
  plot?: string
  /** Scene bounds on the episode timeline in milliseconds. */
  startMs: number
  endMs: number
  segments: DramaAnalysisSegment[]
  images: string[]
  /** Provider indexes of the first and last segment in the scene. */
  source?: { firstSegment?: number; lastSegment?: number }
}

export interface DramaAnalysis {
  provider: DramaAnalysisProvider
  taskId: string
  /** MediaKit status receipt; Unix timestamps are in seconds. */
  receipt?: { requestId?: string; scriptTaskId?: string; durationSeconds?: number; createdAt?: number; finishedAt?: number; expiresAt?: number }
  plot?: string
  scenes: DramaAnalysisScene[]
  people: DramaAnalysisPerson[]
  dialogue: DramaAnalysisDialogue[]
  /** Video metadata and available separated tracks. */
  videos: { id?: string; index?: number; width?: number; height?: number; durationMs?: number; plot?: string; speech?: string; background?: string;
    size?: number; storeUri?: string; speechFile?: string; backgroundFile?: string }[]
  props: { id: string; name: string; description: string; segments: { startMs: number; endMs: number }[] }[]
  warnings: { code?: string; scope?: string; field?: string; message: string }[]
  markdownCheck?: { status: 'matched' | 'different' | 'unrecognized' | 'missing'; sceneCount: number; characterCount: number;
    differences: { kind: 'scene' | 'person'; names: string[] }[] }
}

export const dramaProviderNames: Record<DramaAnalysisMode, string> = {
  frames: '逐镜画面分析',
  volc: '火山 AI MediaKit',
  aliyun: '阿里云 ADB 视频分镜',
}
