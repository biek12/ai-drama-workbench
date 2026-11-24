import type { IPCResult, SettingsOperations } from '../../../shared/settings'
import { ipc, ipcMode } from '../utils/ipcRenderer.js'

const previewChannels = new Set<keyof SettingsOperations>([
  'controller/settings/get', 'controller/settings/update', 'controller/fs/pickDirectory',
  'controller/settings/getReportProfile', 'controller/settings/updateReportProfile',
])

export async function settingsRequest<C extends keyof SettingsOperations>(
  channel: C,
  input?: SettingsOperations[C][0],
): Promise<SettingsOperations[C][1]> {
  if (!ipc || (ipcMode === 'mock' && !previewChannels.has(channel))) throw new Error('请在桌面版工作台中使用本机设置')
  const result = await ipc.invoke(channel, input) as IPCResult<SettingsOperations[C][1]>
  if (result.error) throw new Error(result.error.message)
  if (result.data === undefined) throw new Error('桌面服务未返回结果，请重试')
  return result.data
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请重试'
}
