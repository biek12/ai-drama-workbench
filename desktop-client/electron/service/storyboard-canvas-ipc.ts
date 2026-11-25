import { randomUUID } from 'node:crypto'
import { ipcMain, type BrowserWindow } from 'electron'
import { createCanvas, summarizeCanvas, updateCanvas, type CanvasOperations, type CanvasProject } from '../../shared/storyboard-canvas'
import type { IPCResult } from '../../shared/settings'
import { licensing } from './license-session'
import { database } from './settings-store'

function readCanvas(license: string, id: string): CanvasProject | null {
  if (typeof id !== 'string') throw new Error('画布编号无效')
  const row = database().prepare('SELECT value FROM storyboard_canvas WHERE license_id = ? AND id = ?').get(license, id)
  return typeof row?.value === 'string' ? JSON.parse(row.value) as CanvasProject : null
}

export function registerStoryboardCanvasIpc(window: BrowserWindow): void {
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
  handle('controller/canvas/read', (license, { id }) => readCanvas(license, id))
  handle('controller/canvas/create', (license, input) => {
    const project = createCanvas(input, randomUUID)
    database().prepare('INSERT INTO storyboard_canvas (license_id, id, revision, updated_at, value) VALUES (?, ?, ?, ?, ?)')
      .run(license, project.id, project.revision, project.updatedAt, JSON.stringify(project))
    return project
  })
  handle('controller/canvas/update', (license, input) => {
    const project = updateCanvas(readCanvas(license, input.id), input)
    const { changes } = database().prepare(
      'UPDATE storyboard_canvas SET revision = ?, updated_at = ?, value = ? WHERE license_id = ? AND id = ? AND revision = ?',
    ).run(project.revision, project.updatedAt, JSON.stringify(project), license, project.id, input.revision)
    if (!changes) throw new Error('画布已更新，请重新打开后再保存')
    return project
  })
  window.once('closed', () => channels.forEach((channel) => ipcMain.removeHandler(channel)))
}
