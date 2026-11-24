import { app, shell } from 'electron'
import { licensing } from './license-session'
import type { UpdateStatus } from '../../shared/settings'
import { SettingsError } from './settings-store'

function readUrl(value: string | undefined, message: string): URL {
  if (!value) throw new SettingsError(message)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new SettingsError(message)
  }
  if (url.protocol !== 'https:' || url.username || url.password) throw new SettingsError(message)
  return url
}

export async function getAiBalance(): Promise<{ available: number }> {
  const wallets = await licensing.run(() => licensing.wallets())
  if (!Array.isArray(wallets)) throw new SettingsError('余额数据格式无效')
  const wallet = wallets.find((item) => item?.unit === 'cny_micros')
  if (!wallet) throw new SettingsError('当前授权尚无 AI 余额')
  if (!Number.isSafeInteger(wallet.available) || wallet.available < 0) throw new SettingsError('余额数据格式无效')
  return { available: wallet.available }
}

export async function openRecharge(): Promise<true> {
  const url = readUrl(process.env.DRAMA_AI_RECHARGE_URL, '尚未配置 AI 充值入口')
  try {
    await shell.openExternal(url.href)
  } catch {
    throw new SettingsError('无法打开系统浏览器')
  }
  return true
}

export async function checkUpdate(): Promise<UpdateStatus> {
  const info = await licensing.run(() => licensing.latestUpdate(new URLSearchParams({
    current_version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    channel: 'stable',
  })))
  if (!info || typeof info !== 'object' ||
    !('update_available' in info) || typeof info.update_available !== 'boolean' ||
    !('latest_version' in info) || typeof info.latest_version !== 'string' || !info.latest_version.trim() ||
    !('required' in info) || typeof info.required !== 'boolean') {
    throw new SettingsError('版本服务未返回有效的版本信息')
  }
  return {
    available: info.update_available,
    latestVersion: info.latest_version,
    required: info.required,
    releaseNotes: 'release_notes' in info && typeof info.release_notes === 'string' ? info.release_notes : '',
  }
}
