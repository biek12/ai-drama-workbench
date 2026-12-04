import type { OutputEpisodeSelection } from '../../../shared/production'
import { newPipelineProject, newStoryboardWorkflow, pipelineStages, stagesThrough, storyboardOriginal, summarizeWorkflow, workflowInProgress, type PipelineProject,
  type StoryboardWorkflow, type StoryboardWorkflowOperations, type WorkflowSummary } from '../../../shared/storyboard-workflow'
import { composeVisualPrompt, sourceStyle, type StyleVersion } from '../../../shared/style-presets'
import { listPreviewStyles, resolvePreviewStyle } from './style-presets'
import { previewPreferences } from './workbench'

const prefix = 'demo-workflow:'
const key = (input: OutputEpisodeSelection) => prefix + JSON.stringify([input.dramaId, input.outputId, input.episode])
const save = (value: StoryboardWorkflow) => {
  value.updatedAt = new Date().toISOString()
  sessionStorage.setItem(key(value), JSON.stringify(value))
  return value
}

function advance(value: StoryboardWorkflow): StoryboardWorkflow {
  for (const [key, label] of pipelineStages) {
    if (!value.stages.some((stage) => stage.key === key)) value.stages.push({ key, label, state: 'pending' })
  }
  if (value.state !== 'running') return value
  if (Date.now() - Date.parse(value.updatedAt) < 1400) return value
  const current = value.stages.findIndex(({ state }) => state === 'running')
  if (current < 0) return value
  const stage = value.stages[current]!
  const demoOnly = stage.key === 'novel' || ['generation', 'quality', 'assembly', 'artwork', 'stills', 'pipelineVideo', 'pipelineExport'].includes(stage.key)
  value.stages[current]!.state = demoOnly ? 'unavailable' : 'done'
  if (demoOnly) value.stages[current]!.message = '浏览器演示，请在桌面版运行真实处理'
  if (current === 1) {
    const { durationMs = 6000, subtitles = [] } = value.physicalCuts ?? {}
    if (value.through === 'cuts') value.physicalCuts ??= { durationMs, cuts: [3000], confirmed: false, subtitles }
    value.shots = [0, 3].map((beginSeconds, i) => ({
      id: 'demo-' + i, beginSeconds, endSeconds: beginSeconds + 3, atSeconds: beginSeconds + 1.5,
      description: '', characters: [], views: [], grid: [0.2, 1.1, 1.9, 2.8].map((offset) => ({ atSeconds: beginSeconds + offset })),
    }))
  }
  if (current === 2) {
    for (const shot of value.shots) Object.assign(shot, {
      description: '演示镜头：旧街灯光下，人物缓步走向窗边。门框与街灯分别占据前景和背景。',
      scale: '中景', angle: '平视', camera: '轻推', scene: '旧街店铺 · 暖色光',
      views: ['起幅为固定平视中景，窗灯照亮人物侧脸。', '镜头轻推，人物停在门前并抬头望向窗内。'],
    })
    value.characters = [{ id: 'demo-person', name: '旧街来客', appearance: '深色短发，步伐迟疑', wardrobe: '深青色外套' }]
    for (const shot of value.shots) {
      shot.characters = ['demo-person']
      shot.characterEvidence = [{ characterId: 'demo-person', frame: 0, wardrobe: '深青色外套' }]
    }
  }
  if (stage.key === 'script') {
    value.script = '第 1 场 · 旧街\n\n' + value.shots.map((shot, index) => `镜头 ${index + 1}：${shot.description}`).join('\n\n')
    value.reverseScript = { dialogueSource: { kind: 'unavailable', label: '浏览器演示' },
      scenes: [{ id: 'scene-demo', location: '旧街', shotIds: value.shots.map(({ id }) => id) }], cues: [],
      cards: [{ id: 'scene-demo', title: '旧街', atmosphere: '街灯亮起，窗内透出暖光。', shots: value.shots.map((shot) => ({
        id: shot.id, shotId: shot.id, startMs: Math.round(shot.beginSeconds! * 1000), endMs: Math.round(shot.endSeconds! * 1000),
        action: shot.description, camera: ['平视', '轻推'], people: [], props: [], dialogue: [], visual: ['暖调'],
      })) }] }
    if (value.outputId === storyboardOriginal) {
      const project = readDemoPipelineProject(value.dramaId, '')
      sessionStorage.setItem('preview-pipeline-project:' + value.dramaId, JSON.stringify({ ...project, detectedGenre: '悬疑' }))
    }
  }
  if (current === 6) for (const shot of value.shots) shot.prompt = composeVisualPrompt(shot.description + '\n平视轻推。', value.stylePreset ?? sourceStyle, 'video')
  if (stage.key === 'adaptation') {
    const pipeline = value.pipeline ??= { boards: [], assets: [], exports: 0 }
    pipeline.adaptation = '第 1 场 · 旧街 · 夜\n\n来客走向亮着灯的店铺，抬手准备敲门。窗内有人将一封信推到玻璃前。\n\n来客：你知道我会回来？\n\n屋里人：这封信等了你三年。'
    if (value.physicalCuts) {
      pipeline.adaptationReview ??= { round: 1, confirmed: false }
      if (!pipeline.boards.length) pipeline.boards = value.shots.map((shot, index) => {
        const startMs = Math.round(shot.beginSeconds! * 1000)
        const endMs = Math.round(shot.endSeconds! * 1000)
        const edit = { durationMs: endMs - startMs, actionIndex: 0, description: shot.description,
          dialogue: index === 0 ? '你知道我会回来？' : '', camera: '轻推', prompt: '暖色窗灯，人物在窗边停下。', issue: '' }
        return { id: shot.id, description: edit.description, dialogue: edit.dialogue, prompt: edit.prompt, assets: ['旧街来客'], edit,
          source: { sceneId: 'scene-demo', shotId: shot.id, startMs, endMs, actions: [shot.description], characterIds: shot.characters } }
      })
      pipeline.assets = [{ id: 'demo-person', kind: '人物', name: '旧街来客', description: '深色短发，深青色外套。' }]
    }
  }
  if (stage.key === 'boards' && value.pipeline && !value.pipeline.adaptationReview) {
    value.pipeline.boards = [
      { id: 'board-1', description: '夜色中的旧街，来客停在窗前抬起手。', prompt: '中景轻推，暖色窗灯。', dialogue: '你知道我会回来？', assets: ['来客', '旧街店铺'] },
      { id: 'board-2', description: '窗内一只手将信封推向玻璃。', prompt: '封口特写，焦点沿着信封移动。', dialogue: '这封信等了你三年。', assets: ['旧街店铺', '信封'] },
    ]
    value.pipeline.assets = [
      { id: 'person', kind: '人物', name: '来客', description: '短发，穿深青色外套。' },
      { id: 'location', kind: '场景', name: '旧街店铺', description: '木框窗户，室内亮着暖灯。' },
      { id: 'prop', kind: '道具', name: '信封', description: '泛黄纸面，深红色封蜡。' },
    ]
  }
  if (stage.key === 'pipelineVideo' && value.pipeline) {
    for (const board of value.pipeline.boards) board.videoPrompt = composeVisualPrompt(board.prompt, value.pipeline.stylePreset ?? sourceStyle, 'video')
  }
  const next = nextStage(value)
  if (next) beginStage(value, next)
  else value.state = value.through === 'script' ? 'paused'
    : value.stages.some(({ key, state }) => stagesThrough(value.through).includes(key) && state === 'unavailable') ? 'partial' : 'done'
  value.revision++
  return save(value)
}

function refreshDemoQueue() {
  const records = Object.keys(sessionStorage).filter((item) => item.startsWith(prefix)).flatMap((item) => {
    const raw = sessionStorage.getItem(item)
    return raw ? [advance(JSON.parse(raw) as StoryboardWorkflow)] : []
  })
  const waiting = records.filter(({ state }) => state === 'queued').sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
  const free = Math.max(0, previewPreferences().values.storyboardConcurrency - records.filter(({ state }) => state === 'running').length)
  let position = 0
  for (const [index, value] of waiting.entries()) {
    const stage = nextStage(value)
    if (index < free && stage) {
      beginStage(value, stage)
      value.state = 'running'
      value.revision++
      save(value)
    } else value.queuePosition = ++position
  }
  return records
}

export function readDemoWorkflow(input: OutputEpisodeSelection): StoryboardWorkflow | null {
  return refreshDemoQueue().find((value) => key(value) === key(input)) ?? null
}

function queueDemoWorkflow(value: StoryboardWorkflow) {
  value.state = 'queued'
  value.queuePosition = undefined
  save(value)
  return readDemoWorkflow(value) ?? value
}

function nextStage(value: StoryboardWorkflow) {
  return stagesThrough(value.through).map((key) => value.stages.find((stage) => stage.key === key))
    .find((stage) => stage && !['done', 'unavailable'].includes(stage.state))
}

export function readDemoPipelineProject(id: string, title: string): PipelineProject {
  const item = sessionStorage.getItem('preview-pipeline-project:' + id)
  const project = item ? JSON.parse(item) as PipelineProject : newPipelineProject(title)
  return { ...project, title: project.title || title }
}

export function saveDemoPipelineProject(id: string, project: PipelineProject, styleSelection?: StyleVersion) {
  const { detectedGenre, stylePreset } = readDemoPipelineProject(id, project.title)
  const saved = { ...project, genre: project.genre.trim(), detectedGenre, stylePreset: styleSelection ? resolvePreviewStyle(styleSelection) : stylePreset }
  sessionStorage.setItem('preview-pipeline-project:' + id, JSON.stringify(saved))
  return saved
}

function beginStage(value: StoryboardWorkflow, stage: StoryboardWorkflow['stages'][number]) {
  stage.state = 'running'
  if (stage.key === 'boards' && value.pipeline) {
    value.pipeline.stylePreset ??= readDemoPipelineProject(value.dramaId, '').stylePreset ?? value.stylePreset ?? sourceStyle
  }
}

export function startDemoWorkflow(input: StoryboardWorkflowOperations['controller/materials/startWorkflow'][0]) {
  const value = readDemoWorkflow(input) ?? newStoryboardWorkflow(input, crypto.randomUUID(), input.style, input.budget ?? 0)
  value.stylePreset ??= listPreviewStyles().find(({ id }) => id === value.style) ?? sourceStyle
  if (workflowInProgress(value.state)) return value
  if (input.through === 'cuts' && !value.physicalCuts) {
    for (const stage of value.stages) stage.state = 'pending'
    value.shots = []
    value.characters = []
    value.script = ''
    value.reverseScript = undefined
    value.pipeline = undefined
  }
  if (input.restart && input.through) {
    const through = input.through
    const affected = through === 'script' ? ['analysis', 'script', ...pipelineStages.map(([key]) => key)]
      : through === 'adaptation' || through === 'boards' ? pipelineStages.slice(pipelineStages.findIndex(([key]) => key === through)).map(([key]) => key)
        : [through]
    for (const stage of value.stages) if (affected.includes(stage.key)) stage.state = 'pending'
    if (affected.includes('adaptation')) value.pipeline = undefined
    else if (affected.includes('boards') && value.pipeline) {
      value.pipeline.boards = []
      value.pipeline.assets = []
      value.pipeline.stylePreset = undefined
    }
  }
  value.through = input.through
  value.budget = Math.max(value.budget, input.budget ?? 0)
  if (nextStage(value)) return queueDemoWorkflow(value)
  return save(value)
}

export function controlDemoWorkflow(input: StoryboardWorkflowOperations['controller/materials/controlWorkflow'][0]) {
  const value = readDemoWorkflow(input)
  if (!value) throw new Error('演示分集尚未开始')
  if (input.action === 'pause') {
    value.state = 'paused'
    value.queuePosition = undefined
    value.revision++
  }
  else return startDemoWorkflow({ ...input, style: value.style, budget: value.budget })
  return save(value)
}

export function saveDemoCuts(input: StoryboardWorkflowOperations['controller/materials/savePhysicalCuts'][0]) {
  const value = readDemoWorkflow(input)
  const physical = value?.physicalCuts
  if (!value || !physical || value.revision !== input.revision) throw new Error('切镜结果已更新')
  if (!input.cuts) physical.confirmed = true
  else {
    const edges = [0, ...input.cuts, physical.durationMs]
    if (edges.slice(1).some((edge, index) => edge - edges[index]! < 100)) throw new Error('切点必须按顺序排列，片段至少 0.1 秒')
    value.shots = edges.slice(1).map((end, index) => {
      const begin = edges[index]!
      return { id: 'demo-' + begin, beginSeconds: begin / 1000, endSeconds: end / 1000, atSeconds: (begin + end) / 2000,
        grid: [], description: '', characters: [], views: [] }
    })
    physical.confirmed = false
    physical.cuts = [...input.cuts]
    for (const stage of value.stages) if (!['source', 'cuts'].includes(stage.key)) stage.state = 'pending'
    value.script = ''
    value.characters = []
    value.reverseScript = undefined
    value.pipeline = undefined
  }
  value.revision++
  return save(value)
}

export function saveDemoAdaptation(input: StoryboardWorkflowOperations['controller/materials/saveAdaptationReview'][0]) {
  const value = readDemoWorkflow(input)
  const pipeline = value?.pipeline
  const review = pipeline?.adaptationReview
  if (!value || !pipeline || !review || value.revision !== input.revision) throw new Error('改编结果已更新')
  if (input.feedback && (review.round !== 1 || review.confirmed)) throw new Error('本集只可提交一次反馈')
  pipeline.boards.forEach((board, index) => {
    const row = input.rows[index]!
    Object.assign(board, { edit: row, description: row.description, dialogue: row.dialogue, prompt: row.prompt })
  })
  pipeline.adaptation = '第 1 场 · 旧街\n\n' + pipeline.boards.map(({ description, dialogue }) => [description, dialogue].filter(Boolean).join('\n')).join('\n\n')
  review.confirmed = input.confirm
  value.stages.find(({ key }) => key === 'boards')!.state = input.confirm ? 'done' : 'pending'
  if (input.feedback) {
    review.round = 2
    value.through = 'adaptation'
    value.stages.find(({ key }) => key === 'adaptation')!.state = 'pending'
  }
  value.revision++
  return input.feedback ? queueDemoWorkflow(value) : save(value)
}

export function listDemoWorkflows(dramaId: string): WorkflowSummary[] {
  return refreshDemoQueue().filter((value) => value.dramaId === dramaId).map(summarizeWorkflow)
}
