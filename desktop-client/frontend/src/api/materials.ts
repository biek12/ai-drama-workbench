import type { MaterialOperations } from '../../../shared/materials'
import type { IPCResult } from '../../../shared/settings'
import { ipc } from '../utils/ipcRenderer'

export async function materialRequest<C extends keyof MaterialOperations>(channel: C, input: MaterialOperations[C][0]): Promise<MaterialOperations[C][1]> {
  if (!ipc) throw new Error('桌面材料服务未连接')
  const result = await ipc.invoke(channel, input) as IPCResult<MaterialOperations[C][1]>
  if (result.error) throw new Error(result.error.message)
  if (result.data === undefined) throw new Error('材料服务未返回数据')
  return result.data
}
