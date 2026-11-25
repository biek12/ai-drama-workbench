import type { CanvasOperations } from '../../../shared/storyboard-canvas'
import type { IPCResult } from '../../../shared/settings'
import { ipc } from '../utils/ipcRenderer'

export async function canvasRequest<C extends keyof CanvasOperations>(channel: C, input: CanvasOperations[C][0]): Promise<CanvasOperations[C][1]> {
  if (!ipc) throw new Error('桌面画布服务未连接')
  const result = await ipc.invoke(channel, input) as IPCResult<CanvasOperations[C][1]>
  if (result.error) throw new Error(result.error.message)
  if (result.data === undefined) throw new Error('画布服务未返回结果')
  return result.data
}
