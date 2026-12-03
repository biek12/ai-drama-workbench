import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { ipcMain, type BrowserWindow } from 'electron'
import { createCanvas, summarizeCanvas, updateCanvas, type CanvasOperations, type CanvasProject } from '../../shared/storyboard-canvas'
import type { IPCResult } from '../../shared/settings'
import { licensing } from './license-session'
import { listAssetJobs } from './personal-asset-jobs'
import { generatedAssetForSource } from './personal-asset-store'
import { database } from './settings-store'
import { addSourceProp, readSavedCanvas, storyboardSourceRoot } from './storyboard-source-assets'
import { groupProjectSources, readProjectSources, resolveProjectSource } from './project-source-assets'
import { validAssetProject } from './personal-asset-store'

function previewCanvas(project: CanvasProject, preview: (file: string) => string): CanvasProject {
  if (!project.source) return project
  const root = storyboardSourceRoot(project.source)
  const media = (file?: string) => file && preview(path.join(root, file))
  return { ...project, shots: project.shots.map((shot) => shot.source
    ? { ...shot, source: { ...shot.source, image: media(shot.source.image), clip: media(shot.source.clip) } } : shot) }
}

export function registerStoryboardCanvasIpc(window: BrowserWindow, preview: (file: string) => string): void {
  const channels: (keyof CanvasOperations)[] = []
  function handle<C extends keyof CanvasOperations>(channel: C, action: (license: string, input: CanvasOperations[C][0]) => CanvasOperations[C][1]) {
    ipcMain.handle(channel, (event, input: CanvasOperations[C][0]): IPCResult<CanvasOperations[C][1]> => {
      const request_id = randomUUID()
      try {
        if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
          throw new Error('该窗口无权管理分镜画布')
        }
        const license = licensing.currentLicenseID()
        if (!license) throw new Error('请先激活工作台')
        return { request_id, data: action(license, input) }
      } catch (cause) {
        return { request_id, error: { message: cause instanceof Error ? cause.message : '分镜画布操作失败' } }
      }
    })
    channels.push(channel)
  }
  handle('controller/canvas/list', (license) => database()
    .prepare('SELECT value FROM storyboard_canvas WHERE license_id = ? ORDER BY updated_at DESC, id').all(license)
    .map(({ value }) => summarizeCanvas(JSON.parse(String(value)) as CanvasProject)))
  handle('controller/canvas/read', (license, { id }) => {
    const project = readSavedCanvas(license, id)
    return project && previewCanvas(project, preview)
  })
  handle('controller/canvas/readSource', (license, input) => {
    const { source, root, identity } = resolveProjectSource(license, input)
    const sourceIds = identity?.sourceIds ?? [source.id]
    return { ...source, originalReferences: source.originalReferences.map(({ file, ...timing }) => ({ ...timing, url: preview(path.join(root, file)) })),
      generated: generatedAssetForSource(license, sourceIds, identity?.id, input.stateId),
      generation: listAssetJobs(license).find((job) => !job.reviewRequired && job.original && job.original.stateId === input.stateId &&
        (identity && job.projectSource?.id === identity.id || sourceIds.includes(job.original.sourceId)) &&
        (job.state === 'working' || job.state === 'quoted' && Date.parse(job.expiresAt) > Date.now())) }
  })
  handle('controller/canvas/projectSources', (license, { dramaId }) => {
    validAssetProject(dramaId)
    return readProjectSources(license, dramaId)
  })
  handle('controller/canvas/groupSources', (license, input) => {
    validAssetProject(input.dramaId)
    groupProjectSources(license, input)
    return readProjectSources(license, input.dramaId)
  })
  handle('controller/canvas/addSourceProp', (license, input) => previewCanvas(addSourceProp(license, input), preview))
  handle('controller/canvas/create', (license, input) => {
    const project = createCanvas(input, randomUUID)
    database().prepare('INSERT INTO storyboard_canvas (license_id, id, revision, updated_at, value) VALUES (?, ?, ?, ?, ?)')
      .run(license, project.id, project.revision, project.updatedAt, JSON.stringify(project))
    return previewCanvas(project, preview)
  })
  handle('controller/canvas/update', (license, input) => {
    const project = updateCanvas(readSavedCanvas(license, input.id), input)
    const { changes } = database().prepare(
      'UPDATE storyboard_canvas SET revision = ?, updated_at = ?, value = ? WHERE license_id = ? AND id = ? AND revision = ?',
    ).run(project.revision, project.updatedAt, JSON.stringify(project), license, project.id, input.revision)
    if (!changes) throw new Error('画布已更新，请重新打开后再保存')
    return previewCanvas(project, preview)
  })
  window.once('closed', () => channels.forEach((channel) => ipcMain.removeHandler(channel)))
}
