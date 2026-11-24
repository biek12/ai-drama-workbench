import type { MediaOperations } from '../../../shared/production'
import type { IPCResult } from '../../../shared/settings'
import { ipc } from '../utils/ipcRenderer.js'

export async function mediaRequest<C extends keyof MediaOperations>(channel: C, input?: MediaOperations[C][0]): Promise<MediaOperations[C][1]> {
  if (!ipc) throw new Error('桌面素材服务未连接')
  const result = await ipc.invoke(channel, input) as IPCResult<MediaOperations[C][1]>
  if (result.error) throw new Error(result.error.message)
  if (result.data === undefined) throw new Error('素材服务未返回结果，请重试')
  return result.data
}
