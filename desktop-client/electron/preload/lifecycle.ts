// Adapted from ElectronEgg v5.0.0 for the workbench.
import { app } from 'electron'
import { getMainWindow } from 'ee-core/electron'
import { logger } from 'ee-core/log'
import { registerLicenseIpc } from '../service/license-ipc'
import { registerJianyingIpc } from '../service/jianying-ipc'
import { registerMediaIpc } from '../service/media-ipc'
import { registerMediaPreview } from '../service/media-preview'
import { registerMaterialsIpc } from '../service/materials-ipc'
import { registerPersonalAssetsIpc } from '../service/personal-assets-ipc'
import { registerProductionIpc } from '../service/production-ipc'
import { registerSettingsIpc } from '../service/settings-ipc'
import { registerStoryboardCanvasIpc } from '../service/storyboard-canvas-ipc'
import { suspendWhiteModelsOnQuit } from '../service/storyboard-workflow'
import { registerStylePresetsIpc } from '../service/style-presets'
import { registerWindowControl } from '../service/window-control'

export class Lifecycle {
  ready(): void {
    logger.info('[lifecycle] ready')
  }

  electronAppReady(): void {
    app.once('before-quit', suspendWhiteModelsOnQuit)
    app.on('second-instance', () => {
      const window = getMainWindow()
      if (window.isDestroyed()) return
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
    })
  }

  windowReady(): void {
    const window = getMainWindow()
    registerWindowControl(window)
    registerSettingsIpc(window)
    registerLicenseIpc(window)
    const previewMedia = registerMediaPreview(window)
    registerMediaIpc(window, previewMedia)
    registerMaterialsIpc(window, previewMedia)
    registerPersonalAssetsIpc(window)
    registerStoryboardCanvasIpc(window, previewMedia)
    registerStylePresetsIpc(window)
    registerJianyingIpc(window)
    registerProductionIpc(window)
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.once('ready-to-show', () => window.show())
  }

  beforeClose(): void {
    logger.info('[lifecycle] before-close')
  }
}
