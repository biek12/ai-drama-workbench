import type { OutputEpisodeSelection } from '../../../shared/production'
import { newPipelineProject, newStoryboardWorkflow, pipelineStages, stagesThrough, storyboardOriginal, summarizeWorkflow, type PipelineProject,
  type StoryboardWorkflow, type StoryboardWorkflowOperations, type WorkflowSummary } from '../../../shared/storyboard-workflow'
import { composeVisualPrompt, sourceStyle, type StyleVersion } from '../../../shared/style-presets'
import { listPreviewStyles, resolvePreviewStyle } from './style-presets'

const prefix = 'demo-workflow:'
const key = (input: OutputEpisodeSelection) => prefix + JSON.stringify([input.dramaId, input.outputId, input.episode])
const save = (value: StoryboardWorkflow) => {
  value.updatedAt = new Date().toISOString()
  sessionStorage.setItem(key(value), JSON.stringify(value))
  return value
}

export function readDemoWorkflow(input: OutputEpisodeSelection): StoryboardWorkflow | null {
  const raw = sessionStorage.getItem(key(input))
  if (!raw) return null
  const value = JSON.parse(raw) as StoryboardWorkflow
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
  }
  if (stage.key === 'script') {
    value.script = value.shots.map((shot, index) => `镜头 ${index + 1}：${shot.description}`).join('\n\n')
    if (value.outputId === storyboardOriginal) {
      const project = readDemoPipelineProject(value.dramaId, '')
      sessionStorage.setItem('preview-pipeline-project:' + value.dramaId, JSON.stringify({ ...project, detectedGenre: '悬疑' }))
    }
  }
  if (current === 4) {
    value.characters = [{ id: 'demo-person', name: '旧街来客', appearance: '深色短发，步伐迟疑', wardrobe: '深青色外套' }]
    for (const shot of value.shots) shot.characters = ['demo-person']
  }
  if (current === 6) for (const shot of value.shots) shot.prompt = composeVisualPrompt(shot.description + '\n平视轻推。', value.stylePreset ?? sourceStyle, 'video')
  if (stage.key === 'adaptation') {
    const pipeline = value.pipeline ??= { boards: [], assets: [], exports: 0 }
    pipeline.adaptation = '第 1 场 · 旧街 · 夜\n\n来客走向亮着灯的店铺，抬手准备敲门。窗内有人将一封信推到玻璃前。\n\n来客：你知道我会回来？\n\n屋里人：这封信等了你三年。'
  }
  if (stage.key === 'boards' && value.pipeline) {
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
  const value = readDemoWorkflow(input) ?? newStoryboardWorkflow(input, crypto.randomUUID(), input.style, input.budget)
  value.stylePreset ??= listPreviewStyles().find(({ id }) => id === value.style) ?? sourceStyle
  if (value.state === 'running') return value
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
  value.budget = Math.max(value.budget, input.budget)
  const stage = nextStage(value)
  if (stage) {
    beginStage(value, stage)
    value.state = 'running'
  }
  return save(value)
}

export function controlDemoWorkflow(input: StoryboardWorkflowOperations['controller/materials/controlWorkflow'][0]) {
  const value = readDemoWorkflow(input)
  if (!value) throw new Error('演示分集尚未开始')
  if (input.action === 'pause') value.state = 'paused'
  else return startDemoWorkflow({ ...input, style: value.style, budget: value.budget })
  return save(value)
}

export function listDemoWorkflows(dramaId: string): WorkflowSummary[] {
  return Object.keys(sessionStorage).filter((item) => item.startsWith(prefix)).flatMap((item) => {
    const raw = sessionStorage.getItem(item)
    if (!raw) return []
    const record = JSON.parse(raw) as StoryboardWorkflow
    const value = readDemoWorkflow(record) ?? record
    if (value.dramaId !== dramaId) return []
    return [summarizeWorkflow(value)]
  })
}
