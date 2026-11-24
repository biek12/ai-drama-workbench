// Adapted from ElectronEgg v5.0.0 for the workbench.
import { app as electronApp, protocol } from 'electron'
import { ElectronEgg } from 'ee-core'
import { Lifecycle } from './preload/lifecycle'
import { preload } from './preload'
import { mediaPreviewScheme } from './service/media-preview'

protocol.registerSchemesAsPrivileged([{ scheme: mediaPreviewScheme, privileges: { standard: true, secure: true, stream: true } }])

const app = new ElectronEgg()
const lifecycle = new Lifecycle()

app.register('ready', () => lifecycle.ready())
app.register('electron-app-ready', () => lifecycle.electronAppReady())
app.register('window-ready', () => lifecycle.windowReady())
app.register('before-close', () => lifecycle.beforeClose())
app.register('preload', preload)

void app.run().catch((error: unknown) => {
  console.error('无法启动短剧制作工作台', error)
  electronApp.exit(1)
})
