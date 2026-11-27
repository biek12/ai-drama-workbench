import { app, ipcMain } from 'electron'
import type { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import type { Authorization, LicenseOperations } from '../../shared/licensing'
import type { IPCResult } from '../../shared/settings'
import { CloudError } from './cloud'
import { licensing } from './license-session'
import { restoreStoryboardQueue } from './storyboard-workflow'

async function restoreAfterAuthorization<T extends Authorization | null>(request: Promise<T>): Promise<T> {
  const result = await request
  if (!result || result.license.state === 'active' && result.device.state === 'bound') {
    try { restoreStoryboardQueue() }
    catch (error) { console.error('Failed to restore storyboard queue', error) }
  }
  return result
}

export function registerLicenseIpc(window: BrowserWindow): void {
  const channels: string[] = []
  window.once('closed', () => channels.forEach((channel) => ipcMain.removeHandler(channel)))

  function handle<C extends keyof LicenseOperations>(
    channel: C, action: (input: LicenseOperations[C][0]) => LicenseOperations[C][1] | Promise<LicenseOperations[C][1]>,
  ): void {
    channels.push(channel)
    ipcMain.handle(channel, (event, input: LicenseOperations[C][0]): Promise<IPCResult<LicenseOperations[C][1]>> => {
      if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
        return Promise.resolve({ error: { message: '该窗口无权访问授权服务' }, request_id: randomUUID() })
      }
      return licensing.run(async () => {
        const request_id = randomUUID()
        try {
          return { data: await action(input), request_id }
        } catch (error) {
          if (error instanceof CloudError) {
            return { error: { message: error.message, code: error.code }, request_id: error.requestId ?? request_id }
          }
          console.error('License operation failed', channel, request_id)
          return { error: { message: '授权操作失败，请重试' }, request_id }
        }
      })
    })
  }

  handle('controller/auth/deviceInfo', () => licensing.deviceInfo())
  handle('controller/auth/status', () => restoreAfterAuthorization(licensing.status()))
  handle('controller/auth/recover', () => restoreAfterAuthorization(licensing.recover()))
  handle('controller/auth/activate', (input) => restoreAfterAuthorization(licensing.activate(input?.license_key, false)))
  handle('controller/auth/switchLicense', (input) => restoreAfterAuthorization(licensing.activate(input?.new_license_key, true)))
  handle('controller/auth/logout', () => restoreAfterAuthorization(licensing.logout()))
  handle('controller/auth/resetUnreadableCredentials', () => licensing.resetUnreadableCredentials())
  handle('controller/auth/devices', () => licensing.devices())
  handle('controller/auth/unbindEligibility', (input) => licensing.eligibility(input?.device_id))
  handle('controller/auth/requestUnbind', (input) => licensing.requestUnbind(input))
  handle('controller/auth/unbindRequests', () => licensing.unbindRequests())
  handle('controller/quota/wallets', () => licensing.wallets())
  handle('controller/quota/ledger', (input) => licensing.ledger(input))
  handle('controller/quota/entry', (input) => licensing.entry(input?.entry_id))
  handle('controller/quota/redeem', (input) => licensing.redeem(input))
  handle('controller/app/notices', () => licensing.notices(app.getVersion()))
  handle('controller/app/notice', (input) => licensing.notice(input?.notice_id, app.getVersion()))
  handle('controller/issues/list', (input) => licensing.issues(input?.page))
  handle('controller/issues/get', (input) => licensing.issue(input?.issue_id))
  handle('controller/issues/create', (input) => licensing.createIssue(input))
  handle('controller/issues/message', (input) => licensing.messageIssue(input))
}

