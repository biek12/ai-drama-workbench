import type { AssetOperations } from '../../../shared/personal-assets'
import type { IPCResult } from '../../../shared/settings'
import { ipc } from '../utils/ipcRenderer.js'

export async function assetRequest<C extends keyof AssetOperations>(channel: C, input: AssetOperations[C][0]): Promise<AssetOperations[C][1]> {
  if (!ipc) throw new Error('桌面资产服务未连接')
  const result = await ipc.invoke(channel, input) as IPCResult<AssetOperations[C][1]>
  if (result.error) throw new Error(result.error.message)
  if (result.data === undefined) throw new Error('资产服务未返回结果')
  return result.data
}
