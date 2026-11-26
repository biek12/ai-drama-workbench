import type { IPCResult } from '../../../shared/settings'
import type { StyleOperations } from '../../../shared/style-presets'
import { ipc } from '../utils/ipcRenderer'

export async function styleRequest<C extends keyof StyleOperations>(channel: C, input: StyleOperations[C][0]): Promise<StyleOperations[C][1]> {
  if (!ipc) throw new Error('桌面风格预设服务未连接')
  const result = await ipc.invoke(channel, input) as IPCResult<StyleOperations[C][1]>
  if (result.error) throw new Error(result.error.message)
  if (result.data === undefined) throw new Error('风格预设服务未返回结果')
  return result.data
}
