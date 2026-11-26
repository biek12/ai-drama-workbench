import path from 'node:path'
import { app } from 'electron'

export function scriptRuntimeDirectory() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return undefined
  return app.isPackaged
    ? path.join(process.resourcesPath, 'extraResources', 'script-runtime')
    : path.join(app.getAppPath(), 'build', 'script-runtime', 'x64')
}
