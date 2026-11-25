import { createCanvas, summarizeCanvas, updateCanvas, type CanvasCreate, type CanvasProject, type CanvasUpdate } from '../../../shared/storyboard-canvas'

const storageKey = 'drama-workbench.preview-canvases'

function readProjects(): CanvasProject[] {
  return JSON.parse(localStorage.getItem(storageKey) ?? '[]') as CanvasProject[]
}

export function listPreviewCanvases() {
  return readProjects().sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).map(summarizeCanvas)
}

export function readPreviewCanvas(id: string) {
  return readProjects().find((item) => item.id === id) ?? null
}

export function createPreviewCanvas(input: CanvasCreate) {
  const project = createCanvas(input, () => crypto.randomUUID())
  localStorage.setItem(storageKey, JSON.stringify([...readProjects(), project]))
  return project
}

export function updatePreviewCanvas(input: CanvasUpdate) {
  const projects = readProjects()
  const project = updateCanvas(projects.find((item) => item.id === input.id) ?? null, input)
  localStorage.setItem(storageKey, JSON.stringify(projects.map((item) => item.id === project.id ? project : item)))
  return project
}
