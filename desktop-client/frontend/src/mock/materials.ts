import type { MaterialContext, MaterialPoster, MaterialRequest, MaterialRun, NovelAttribution, OverviewVersions, OverviewVersionKind, StoryboardEpisode, StoryboardProject, StoryboardShot } from '../../../shared/materials'
import { exampleTitles } from '../demo/production'
import { previewDrama } from './workbench'

const runs: MaterialRun[] = []
const versionText = new Map<string, string>()
const novels = new Map<string, NovelAttribution>()
const selections = new Map<string, string>()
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
const storyText = '几位多年未见的朋友在旧街重逢，一封迟到的信让他们重新面对当年的约定。'

export function previewMaterialContext(dramaId: string): MaterialContext {
  const detail = previewDrama({ id: dramaId })
  if (!detail) throw new Error('找不到演示剧目')
  const { drama, outputs } = detail
  const directory = 'D:\\演示素材\\转码成片'
  const versions = previewOverviewVersions(dramaId, 'synopsis')
  const synopsis = versions.items.find(({ id }) => versions.current === id)
  return {
    dramaId, title: drama.outputTitle.trim() || drama.name,
    outputs: outputs.map(({ id, name, episodes }) => ({ id, name, directory: directory + '\\' + name, episodes: episodes.map(({ name }) => name) })),
    standaloneOutput: { id: 'preview-materials', name: '制作材料', directory, episodes: [] },
    synopsis: synopsis?.text ? { text: synopsis.text, source: synopsis.label, versionId: synopsis.id } : undefined,
    novel: novels.get(dramaId),
    qualifications: [],
  }
}

export function previewMaterialPoster(dramaId: string, versionId?: string): MaterialPoster | null {
  const versions = previewOverviewVersions(dramaId, 'poster')
  const id = versionId ?? versions.current
  if (!id || !versions.items.some((item) => item.id === id)) return null
  const title = versionText.get(id) ?? previewMaterialContext(dramaId).title
  const canvas = document.createElement('canvas')
  canvas.width = 360
  canvas.height = 540
  const context = canvas.getContext('2d')
  if (!context) return null
  const gradient = context.createLinearGradient(0, 0, 360, 540)
  gradient.addColorStop(0, parseInt(id.charAt(0), 16) % 2 ? '#28346c' : '#365c59')
  gradient.addColorStop(1, '#825683')
  context.fillStyle = gradient
  context.fillRect(0, 0, 360, 540)
  context.fillStyle = '#fff4e5'
  context.textAlign = 'center'
  context.font = 'bold 30px sans-serif'
  context.fillText(title, 180, 260, 310)
  context.font = '15px sans-serif'
  context.fillText('演示海报', 180, 470)
  return { image: canvas.toDataURL(), source: '演示海报', versionId: id }
}

export function previewOverviewVersions(dramaId: string, kind: OverviewVersionKind): OverviewVersions {
  const drama = previewDrama({ id: dramaId })?.drama
  if (!drama) throw new Error('找不到演示剧目')
  const history = runs.filter((run) => run.dramaId === dramaId && run.kind === kind)
  if (kind === 'title') {
    const saved = drama.outputTitle.trim()
    const titles = new Set([saved, ...history.flatMap((run) => run.titles ?? [])].filter((title) => title && title !== drama.name))
    return {
      current: saved && saved !== drama.name ? 'title:' + saved : 'source',
      items: [{ id: 'source', label: drama.name }, ...Array.from(titles, (title) => ({ id: 'title:' + title, label: title }))],
    }
  }
  const items = history.map(({ id, createdAt }) => ({
    id, createdAt, label: kind === 'poster' ? '生成的海报' : '生成的简介',
    text: kind === 'synopsis' ? versionText.get(id) : undefined,
  }))
  const original = kind === 'synopsis' && dramaId === 'demo-drama-1' ? [{ id: 'source', label: '源素材简介', text: storyText }] : []
  return { items: [...items, ...original], current: selections.get(dramaId + ':' + kind) ?? items[0]?.id ?? original[0]?.id }
}

export function selectPreviewOverviewVersion(dramaId: string, kind: 'synopsis' | 'poster', versionId: string): true {
  if (!previewOverviewVersions(dramaId, kind).items.some(({ id }) => id === versionId)) throw new Error('找不到此版本')
  selections.set(dramaId + ':' + kind, versionId)
  return true
}

export function savePreviewNovel(dramaId: string, novel: NovelAttribution | null): true {
  if (novel) novels.set(dramaId, novel)
  else novels.delete(dramaId)
  return true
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
    titles: input.kind === 'title' ? exampleTitles.get(previewDrama({ id: input.dramaId })?.drama.name ?? '') : undefined,
    message: '演示产物清单',
  }
  runs.unshift(run)
  const drama = previewDrama({ id: input.dramaId })?.drama
  const title = drama?.outputTitle || drama?.name || '短剧'
  if (input.kind === 'poster') versionText.set(run.id, title)
  if (input.kind === 'synopsis') {
    versionText.set(run.id, `《${title}》讲述一次久别重逢如何打破平静，让几位故友重新面对当年的选择。`)
  }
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
