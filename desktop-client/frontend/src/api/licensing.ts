import type { CloudIssue, LicenseOperations, LicenseState } from '../../../shared/licensing'
import type { IPCResult } from '../../../shared/settings'

export class LicenseError extends Error {
  constructor(message: string, readonly code?: string, readonly requestId?: string) { super(message) }
}

export async function licenseRequest<C extends keyof LicenseOperations>(
  channel: C, input?: LicenseOperations[C][0],
): Promise<LicenseOperations[C][1]> {
  const ipc = window.electron?.ipcRenderer
  if (!ipc) throw new LicenseError('请在桌面版工作台中使用授权服务')
  const result = await ipc.invoke(channel, input) as IPCResult<LicenseOperations[C][1]>
  if (result.error) throw new LicenseError(result.error.message, result.error.code, result.request_id)
  if (result.data === undefined) throw new LicenseError('桌面服务未返回结果，请重试')
  return result.data
}

export const licenseStateLabels: Record<LicenseState, string> = {
  active: '有效', expired: '已到期', frozen: '已冻结', unused: '待激活', activation_expired: '激活截止', revoked: '已撤销',
}

export const issueStateLabels: Record<CloudIssue['state'], string> = {
  new: '待受理', in_progress: '处理中', waiting_customer: '待补充', waiting_admin: '待客服回复', closed: '已关闭',
}

export function formatAIBalance(micros: number): string {
  return '¥ ' + (micros / 1000000).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
}

export function displayDate(value?: string | null): string {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—'
}

