import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { AssistantMessage, JsonObject, Model } from '@earendil-works/pi-ai' with { 'resolution-mode': 'import' }
import type { AgentTool } from '@earendil-works/pi-agent-core' with { 'resolution-mode': 'import' }
import { whiteModelMaximumRounds } from '../../shared/storyboard-workflow'

export interface WhiteModelSample {
  t: number
  pose: [number, number, number, number][] | null
  camera: [number, number, number, number]
  track: boolean
}

export interface WhiteModelEvidence {
  duration: number
  width: number
  height: number
  samples: WhiteModelSample[]
  motion: string
  backgroundCoverage: number
  poseCoverage: number
  warnings: string[]
}

export interface WhiteModelPlan {
  camera: string
  cameraMode: 'estimated' | 'fixed' | 'pan' | 'truck' | 'zoom'
  blocking: string
  actions: { at: number; label: string }[]
  uncertainties: string[]
}

export interface WhiteModelVisionInput {
  timestamps: number[]
  instruction: string
}
export class WhiteModelPlanError extends Error {}

const imagesPerRound = 5
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
const model: Model<'workbench-storyboard'> = {
  id: 'storyboard', name: '工作台分镜分析', provider: 'workbench', api: 'workbench-storyboard', baseUrl: '',
  reasoning: false, contextWindow: 8192, maxTokens: 1800, input: ['text'], cost,
}
const planSchema = {
  type: 'object', additionalProperties: false,
  required: ['camera', 'cameraMode', 'blocking', 'actions', 'uncertainties'],
  properties: {
    camera: { type: 'string', minLength: 1, maxLength: 200 },
    cameraMode: { type: 'string', enum: ['estimated', 'fixed', 'pan', 'truck', 'zoom'] },
    blocking: { type: 'string', minLength: 1, maxLength: 400 },
    actions: { type: 'array', maxItems: 12, items: {
      type: 'object', additionalProperties: false, required: ['at', 'label'],
      properties: { at: { type: 'number', minimum: 0 }, label: { type: 'string', minLength: 1, maxLength: 80 } },
    } },
    uncertainties: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 140 } },
  },
} as const

function sampleTimestamps(evidence: WhiteModelEvidence) {
  const samples = evidence.samples
  return [...new Set([0, .25, .5, .75, 1].map((part) => samples[Math.round(part * (samples.length - 1))]!.t))]
}

function compactEvidence(evidence: WhiteModelEvidence) {
  const samples = evidence.samples.filter((_, index) => index % Math.max(1, Math.ceil(evidence.samples.length / 20)) === 0)
  return JSON.stringify({
    duration: evidence.duration, backgroundCoverage: evidence.backgroundCoverage, poseCoverage: evidence.poseCoverage,
    motion: evidence.motion, warnings: evidence.warnings,
    samples: samples.map(({ t, pose, camera, track }) => ({ t, camera, track,
      hips: pose?.slice(23, 25).map(([x, y, , visible]) => [x, y, visible]),
      feet: pose?.slice(27, 29).map(([x, y, , visible]) => [x, y, visible]),
    })),
  })
}

function checkPlan(input: unknown, duration: number): WhiteModelPlan {
  if (!input || typeof input !== 'object') throw new WhiteModelPlanError('AI 返回的白模方案无效')
  const value = input as WhiteModelPlan
  const short = (field: unknown, max: number) => typeof field === 'string' && !!field.trim() && field.length <= max
  if (!short(value.camera, 200) || !short(value.blocking, 400) ||
    !planSchema.properties.cameraMode.enum.some((mode) => mode === value.cameraMode) ||
    !Array.isArray(value.actions) || value.actions.length > 12 ||
    value.actions.some((item) => !item || !Number.isFinite(item.at) || item.at < 0 || item.at > duration || !short(item.label, 80)) ||
    !Array.isArray(value.uncertainties) || value.uncertainties.length > 8 || value.uncertainties.some((item) => !short(item, 140))) {
    throw new WhiteModelPlanError('AI 返回的走位、运镜或动作时点超出白模方案范围')
  }
  return { camera: value.camera.trim(), cameraMode: value.cameraMode, blocking: value.blocking.trim(),
    actions: value.actions.map(({ at, label }) => ({ at, label: label.trim() })).sort((a, b) => a.at - b.at),
    uncertainties: value.uncertainties.map((item) => item.trim()) }
}

export async function runWhiteModelAgent(
  resources: string, evidence: WhiteModelEvidence, vision: (input: WhiteModelVisionInput) => Promise<Buffer | undefined>, signal: AbortSignal,
) {
  const [{ Agent }, { createAssistantMessageEventStream }, { loadSkillsFromDir }] = await Promise.all([
    import('@earendil-works/pi-agent-core'), import('@earendil-works/pi-ai'), import('@earendil-works/pi-coding-agent'),
  ])
  const loaded = loadSkillsFromDir({ dir: path.join(resources, 'white-model-skills', 'blender-video-recreate'), source: 'embedded' })
  const skill = loaded.skills.find(({ name }) => name === 'blender-video-recreate')
  if (!skill) throw new Error('安装资源缺少白模分析 Skill')
  const instructions = (await readFile(skill.filePath, 'utf8')).split(/^---\s*$/m).at(-1)!.trim()
  const summary = compactEvidence(evidence)
  let timestamps = sampleTimestamps(evidence)
  const seen = new Set<number>()
  const observations: string[] = []
  let round = 0
  let result: WhiteModelPlan | undefined
  let analysisError: Error | undefined
  const tools: AgentTool[] = [
    {
      name: 'sample_frames', label: '补采样', description: '在指定片段相对秒数补充画面',
      parameters: { type: 'object', additionalProperties: false, required: ['timestamps'],
        properties: { timestamps: { type: 'array', minItems: 1, maxItems: imagesPerRound, items: { type: 'number', minimum: 0 } } } },
      async execute(_id, input) {
        const requested = (input as { timestamps: number[] }).timestamps
        timestamps = [...new Set(requested.filter((at) => at <= evidence.duration).map((at) =>
          evidence.samples.reduce((closest, sample) => Math.abs(sample.t - at) < Math.abs(closest - at) ? sample.t : closest, evidence.samples[0]!.t),
        ))].filter((at) => !seen.has(at))
        if (!timestamps.length) throw new Error('补帧时点已观察或超出片段，请按现有证据提交')
        return { content: [{ type: 'text', text: '本地已选取补帧时点 ' + timestamps.join(', ') }], details: undefined }
      },
    },
    {
      name: 'submit_plan', label: '提交分镜方案', description: '提交可供白模校对的结构化走位与运镜',
      parameters: planSchema,
      async execute(_id, input) {
        result = checkPlan(input, evidence.duration)
        return { content: [{ type: 'text', text: '已通过分镜方案校验' }], details: undefined }
      },
    },
  ]
  const agent = new Agent({
    initialState: { model, systemPrompt: instructions, tools },
    async streamFn(_model, context) {
      const stream = createAssistantMessageEventStream()
      const response: AssistantMessage = {
        role: 'assistant', api: model.api, provider: model.provider, model: model.id, content: [], stopReason: 'stop',
        usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } }, timestamp: Date.now(),
      }
      stream.push({ type: 'start', partial: response })
      try {
        signal.throwIfAborted()
        if (result) {
          stream.push({ type: 'done', reason: 'stop', message: response })
          return stream
        }
        if (round >= whiteModelMaximumRounds || !timestamps.length) throw new WhiteModelPlanError('AI 补帧后未返回可用的分镜方案')
        const current = [...timestamps]
        timestamps = []
        current.forEach((at) => seen.add(at))
        round++
        const prior = context.messages.flatMap((message) => message.role === 'toolResult'
          ? message.content.flatMap((item) => item.type === 'text' ? [item.text] : []) : []).join('\n').slice(-1000)
        const raw = await vision({ timestamps: current, instruction: [
          instructions, '只输出一个 JSON 对象。图片顺序对应 timestamps（片段内秒数）。',
          '本地证据 ' + summary, prior, ...observations,
          round < whiteModelMaximumRounds ? '需要补看时返回 {"sampleFrames":[片段内秒数，最多5个],"observations":"本轮已观察到的事实及时间（400字内）"}，否则返回 {"plan": {...}}。' :
            '本轮请返回 {"plan": {...}}，将不足的证据写入 uncertainties。',
          'plan JSON Schema ' + JSON.stringify(planSchema),
        ].join('\n') })
        signal.throwIfAborted()
        if (!raw) throw new Error('AI 分镜分析没有返回结果')
        let parsed: { sampleFrames?: number[]; observations?: string; plan?: unknown }
        try {
          parsed = JSON.parse(raw.toString('utf8').trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ''))
        } catch (error) {
          throw new WhiteModelPlanError('AI 白模分析未返回有效的 JSON', { cause: error })
        }
        if (!parsed || typeof parsed !== 'object') throw new WhiteModelPlanError('AI 返回的白模方案无效')
        const name = round < whiteModelMaximumRounds && Array.isArray(parsed.sampleFrames) ? 'sample_frames' : 'submit_plan'
        if (name === 'sample_frames' && typeof parsed.observations === 'string') observations.push('上一轮画面观察 ' + parsed.observations.slice(0, 400))
        const args: JsonObject = name === 'sample_frames' ? { timestamps: parsed.sampleFrames ?? [] }
          : { ...checkPlan(parsed.plan ?? parsed, evidence.duration) }
        response.content.push({ type: 'toolCall', id: 'white-model-' + round, name, arguments: args })
        response.stopReason = 'toolUse'
        stream.push({ type: 'done', reason: 'toolUse', message: response })
      } catch (error) {
        if (error instanceof Error) analysisError = error
        response.stopReason = signal.aborted ? 'aborted' : 'error'
        response.errorMessage = error instanceof Error ? error.message : 'AI 白模分析失败'
        stream.push({ type: 'error', reason: response.stopReason, error: response })
      }
      return stream
    },
  })
  const cancel = () => agent.abort()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    await agent.prompt('按白模 Skill 分析并提交这个物理镜头。')
    signal.throwIfAborted()
    if (!result) throw analysisError ?? new Error(agent.state.errorMessage || 'AI 未提交有效的白模分镜方案')
    return result as WhiteModelPlan
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
