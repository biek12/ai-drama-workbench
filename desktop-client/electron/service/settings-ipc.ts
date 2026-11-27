import { app, dialog, ipcMain } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { directoryLabels } from '../../shared/settings'
import type { IPCResult, SettingsOperations } from '../../shared/settings'
import { CloudError } from './cloud'
import { checkUpdate, getAiBalance, openRecharge } from './settings-cloud'
import {
  getPreferences, getReportProfile, isDirectoryField, savePreferences, saveReportProfile,
  selectableDirectory, SettingsError,
} from './settings-store'
import { setStoryboardConcurrency } from './storyboard-workflow'

export function registerSettingsIpc(window: BrowserWindow): void {
  let cleanupId: string | undefined
  let cleaning = false
  const session = window.webContents.session
  const registered: string[] = []
  window.once('closed', () => {
    registered.forEach((channel) => ipcMain.removeHandler(channel))
  })

  function handle<C extends keyof SettingsOperations>(
    channel: C,
    action: (input: SettingsOperations[C][0]) => SettingsOperations[C][1] | Promise<SettingsOperations[C][1]>,
  ): void {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent, input: SettingsOperations[C][0]): Promise<IPCResult<SettingsOperations[C][1]>> => {
      const request_id = randomUUID()
      try {
        if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
          throw new SettingsError('该窗口无权访问本机设置')
        }
        return { data: await action(input), request_id }
      } catch (error) {
        if (error instanceof SettingsError || error instanceof CloudError) return { error: { message: error.message }, request_id }
        console.error('Settings operation failed', channel, request_id, error)
        return { error: { message: '操作失败，请重试' }, request_id }
      }
    })
    registered.push(channel)
  }

  handle('controller/settings/get', getPreferences)
  handle('controller/settings/update', async (input) => {
    const saved = await savePreferences(input)
    setStoryboardConcurrency(saved.values.storyboardConcurrency)
    return saved
  })
  handle('controller/settings/getReportProfile', getReportProfile)
  handle('controller/settings/updateReportProfile', saveReportProfile)
  handle('controller/fs/pickDirectory', async (input) => {
    if (!isDirectoryField(input?.field)) throw new SettingsError('目录用途无效')
    const result = await dialog.showOpenDialog(window, {
      title: `选择${directoryLabels[input.field]}`,
      defaultPath: selectableDirectory(input.current),
      properties: input.field === 'workDir' ? ['openDirectory'] : ['openDirectory', 'createDirectory'],
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  })
  handle('controller/settings/previewCleanup', async () => {
    if (cleaning) throw new SettingsError('正在清理缓存，请稍候')
    const bytes = await session.getCacheSize()
    cleanupId = randomUUID()
    return { id: cleanupId, bytes }
  })
  handle('controller/settings/executeCleanup', async (input) => {
    if (cleaning || !cleanupId || input?.id !== cleanupId || input.confirmed !== true) {
      throw new SettingsError('请重新确认清理范围')
    }
    cleanupId = undefined
    cleaning = true
    try {
      await session.clearCache()
      return { remainingBytes: await session.getCacheSize() }
    } finally {
      cleaning = false
    }
  })
  handle('controller/app/version', () => app.getVersion())
  handle('controller/app/checkUpdate', checkUpdate)
  handle('controller/settings/aiBalance', getAiBalance)
  handle('controller/settings/openRecharge', openRecharge)
}
