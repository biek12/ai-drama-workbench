import { randomUUID } from 'node:crypto'
import { ipcMain, type BrowserWindow } from 'electron'
import type { IPCResult } from '../../shared/settings'
import { systemStyles, validateStyleDraft, type StyleOperations, type StylePreset, type StyleVersion } from '../../shared/style-presets'
import { licensing } from './license-session'
import { discardAssetPolish, polishAsset, quoteStylePolish } from './personal-asset-polish'
import { database } from './settings-store'

function styleStore() {
  const db = database()
  db.exec(`CREATE TABLE IF NOT EXISTS style_preset (
    license TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, value TEXT NOT NULL,
    PRIMARY KEY (license, id)
  )`)
  return db
}

export function resolveStylePreset(license: string, id: string, version?: number): StylePreset {
  if (typeof id !== 'string' || id.length > 64) throw new Error('风格编号无效')
  const system = systemStyles.find((item) => item.id === id)
  const row = system ? undefined : styleStore().prepare('SELECT value FROM style_preset WHERE license = ? AND id = ?').get(license, id)
  const preset = system ?? (row ? JSON.parse(String(row.value)) as StylePreset : undefined)
  if (!preset || (version !== undefined && preset.version !== version)) throw new Error('风格已修改或移除，请重新选择')
  return preset
}

export function registerStylePresetsIpc(window: BrowserWindow) {
  const channels: (keyof StyleOperations)[] = []
  function handle<C extends keyof StyleOperations>(channel: C, action: (license: string, input: StyleOperations[C][0]) => StyleOperations[C][1] | Promise<StyleOperations[C][1]>) {
    ipcMain.handle(channel, async (event, input: StyleOperations[C][0]): Promise<IPCResult<StyleOperations[C][1]>> => {
      const request_id = randomUUID()
      try {
        if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('该窗口无权管理风格预设')
        const license = licensing.currentLicenseID()
        if (!license) throw new Error('请先激活工作台')
        return { request_id, data: await action(license, input) }
      } catch (cause) {
        return { request_id, error: { message: cause instanceof Error ? cause.message : '风格预设操作失败' } }
      }
    })
    channels.push(channel)
  }
  handle('controller/styles/list', (license) => [...systemStyles, ...styleStore()
    .prepare("SELECT value FROM style_preset WHERE license = ? ORDER BY json_extract(value, '$.name'), id").all(license)
    .map(({ value }) => JSON.parse(String(value)) as StylePreset)])
  handle('controller/styles/save', (license, { draft, existing }) => {
    const clean = validateStyleDraft(draft)
    const db = styleStore()
    if (!existing) {
      const preset: StylePreset = { ...clean, id: randomUUID(), version: 1, source: 'personal' }
      db.prepare('INSERT INTO style_preset VALUES (?, ?, ?, ?)').run(license, preset.id, preset.version, JSON.stringify(preset))
      return preset
    }
    const current = resolveStylePreset(license, existing.id, existing.version)
    if (current.source !== 'personal') throw new Error('可复制系统预设后再编辑')
    const preset: StylePreset = { ...current, ...clean, version: current.version + 1 }
    const { changes } = db.prepare('UPDATE style_preset SET version = ?, value = ? WHERE license = ? AND id = ? AND version = ?')
      .run(preset.version, JSON.stringify(preset), license, current.id, current.version)
    if (!changes) throw new Error('风格已修改，请重新打开后再编辑')
    return preset
  })
  handle('controller/styles/remove', (license, input: StyleVersion) => {
    const current = resolveStylePreset(license, input.id, input.version)
    if (current.source !== 'personal') throw new Error('系统预设不可移除')
    const { changes } = styleStore().prepare('DELETE FROM style_preset WHERE license = ? AND id = ? AND version = ?')
      .run(license, current.id, current.version)
    if (!changes) throw new Error('风格已修改，请重新打开后再移除')
    return true as const
  })
  handle('controller/styles/quotePolish', quoteStylePolish)
  handle('controller/styles/polish', polishAsset)
  handle('controller/styles/discardPolish', discardAssetPolish)
  window.once('closed', () => channels.forEach((channel) => ipcMain.removeHandler(channel)))
}
