import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'

export function detectDraftDirectory(localAppData = process.env.LOCALAPPDATA): string | null {
  if (!localAppData) return null
  const userData = path.join(localAppData, 'JianyingPro', 'User Data')
  const configPath = path.join(userData, 'Config', 'globalSetting')
  try {
    const config = statSync(configPath)
    if (config.isFile() && config.size <= 64 * 1024) {
      const contents = readFileSync(configPath, 'utf8')
      const custom = contents.match(/^currentCustomDraftPath[^\S\r\n]*=([^\r\n]*)/m)?.[1]?.trim().replace(/^"(.*)"$/, '$1')
      if (custom && path.isAbsolute(custom) && statSync(custom).isDirectory()) return path.normalize(custom)
    }
  } catch {
    // Jianying may not have written its configuration yet.
  }
  const directory = path.join(userData, 'Projects', 'com.lveditor.draft')
  try {
    return statSync(directory).isDirectory() ? directory : null
  } catch {
    return null
  }
}
