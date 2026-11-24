import type { MaterialContext, MaterialRequest, MaterialRun, StoryboardEpisode, StoryboardProject, StoryboardShot } from '../../../shared/materials'
import { previewDrama } from './workbench'

const runs: MaterialRun[] = []
const storyProgress: StoryboardEpisode[] = [
  { outputId: 'preview-demo-drama-1', episode: '第01集.mp4', state: 'done', runId: 'preview-storyboard' },
]
const files = {
  cost: ['成本图.docx', '成本图.pdf', '成本图.png'],
  synopsis: ['剧名.txt', '简介.txt'],
  storyboard: ['过程图.jpg', '分镜明细.json'],
  poster: ['海报.png'],
  image_effects: ['图像特效.png'],
} as const

export function previewMaterialContext(dramaId: string): MaterialContext {
  const detail = previewDrama({ id: dramaId })
  if (!detail) throw new Error('找不到演示剧目')
  const { drama, outputs } = detail
  const directory = 'D:\\演示素材\\转码成片'
  return {
    dramaId, title: drama.outputTitle.trim() || drama.name,
    outputs: outputs.map(({ id, name, episodes }) => ({ id, name, directory: directory + '\\' + name, episodes: episodes.map(({ name }) => name) })),
    standaloneOutput: { id: 'preview-materials', name: '制作材料', directory, episodes: [] },
    synopsis: dramaId === 'demo-drama-1' ? { text: '几位多年未见的朋友在旧街重逢，一封迟到的信让他们重新面对当年的约定。', source: '演示剧情简介' } : undefined,
    qualifications: [],
  }
}

export function previewMaterialRuns(dramaId: string, scope?: 'storyboard'): MaterialRun[] {
  const history = runs.filter((run) => run.dramaId === dramaId && (!scope || run.kind === 'storyboard'))
  if (scope && dramaId === 'demo-drama-1') history.push({
    id: 'preview-storyboard', dramaId, kind: 'storyboard', mode: 'ai', createdAt: '2026-01-02T10:00:00Z', state: 'done', message: '演示分镜',
  })
  return history
}

export function startPreviewMaterial(input: MaterialRequest): MaterialRun {
  const run: MaterialRun = {
    id: crypto.randomUUID(), dramaId: input.dramaId, kind: input.kind, mode: input.kind === 'cost' ? 'local' : 'ai',
    createdAt: new Date().toISOString(), state: 'done',
    files: input.kind === 'title' ? [] : [...files[input.kind]],
    message: '演示产物清单',
  }
  runs.unshift(run)
  if (input.kind === 'storyboard' && input.episode && input.outputId) {
    storyProgress.unshift({ outputId: input.outputId, episode: input.episode, runId: run.id, state: 'done' })
  }
  return run
}

export function updatePreviewMaterial(id: string): MaterialRun {
  const run = runs.find((item) => item.id === id)
  if (!run) throw new Error('找不到演示记录')
  return run
}

export function previewStoryboardProgress(dramaId: string): StoryboardEpisode[] {
  return storyProgress.filter(({ outputId }) => outputId === 'preview-' + dramaId)
}

export function previewStoryboard(outputId: string, episode: string): StoryboardShot[] {
  if (!storyProgress.some((item) => item.outputId === outputId && item.episode === episode)) return []
  return [
    { description: '人物停在旧街店铺外，看向窗内，镜头从身后缓慢推进。', prompt: '夜晚旧街，暖色窗灯，人物背影，镜头缓推。', scene: '旧街店铺外', roles: '一位停步的人' },
    { description: '两人在窗边对视，其中一人将信封推向桌面中央。', prompt: '窗边暖色侧光，双人中景，对视后切入推信封的手部特写。', scene: '店铺窗边', roles: '窗边对坐的两人' },
  ].map((shot, index) => {
    const beginSeconds = index * 4
    return { ...shot, beginSeconds, endSeconds: beginSeconds + 4, atSeconds: beginSeconds + 2,
      grid: [0.5, 1.5, 2.5, 3.5].map((offset) => ({ atSeconds: beginSeconds + offset })) }
  })
}

export function previewStoryboardProject(dramaId: string): StoryboardProject {
  const saved = sessionStorage.getItem('preview-storyboard-' + dramaId)
  return saved ? JSON.parse(saved) as StoryboardProject : { revision: 0, script: '', characters: [], shots: {} }
}

export function savePreviewStoryboardProject(dramaId: string, project: StoryboardProject): StoryboardProject {
  const next = { ...project, revision: project.revision + 1 }
  sessionStorage.setItem('preview-storyboard-' + dramaId, JSON.stringify(next))
  return next
}
