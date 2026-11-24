// 自定义标题栏 / 系统托盘的窗口控制服务。
//
// 设计要点：
// 1. 点击"关闭"不再直接销毁窗口，而是隐藏到托盘，保证后台任务（转码、导出等）
//    不因窗口关闭而中断；只有用户明确选择"全部退出"时才 app.quit()。
// 2. 所有 IPC 都校验事件来源，拒绝非主窗口的调用。
// 3. 托盘菜单同时提供"显示/隐藏"与"退出"，作为标题栏之外的兜底入口。

import { app, ipcMain, Menu, nativeImage, Tray } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent, MenuItemConstructorOptions, NativeImage } from 'electron'
import { getBaseDir } from 'ee-core/ps'
import { logger } from 'ee-core/log'
import { WindowChannels, WindowEvents, type CloseChoice } from '../../shared/window'

export class WindowControl {
  private readonly window: BrowserWindow
  private tray?: Tray
  /** 真正允许窗口销毁（退出流程）时才置 true */
  private quitting = false
  private readonly channels = Object.values(WindowChannels)

  constructor(window: BrowserWindow) {
    this.window = window
    // 任何进入应用退出流程的场景（含系统关机）都放行窗口关闭，避免被托盘拦截卡住。
    app.on('before-quit', () => { this.quitting = true })
    this.registerIpc()
    this.registerWindowEvents()
    this.createTray()
  }

  private allowed(event: IpcMainInvokeEvent): boolean {
    return !this.window.isDestroyed() && event.sender === this.window.webContents
  }

  private handle(channel: string, fn: (event: IpcMainInvokeEvent) => unknown): void {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent) => {
      if (!this.allowed(event)) throw new Error('无权执行窗口操作')
      return fn(event)
    })
  }

  private registerIpc(): void {
    this.handle(WindowChannels.minimize, () => {
      if (this.window.isMinimized()) this.window.restore()
      else this.window.minimize()
    })

    this.handle(WindowChannels.toggleMaximize, () => {
      if (this.window.isMaximized()) this.window.unmaximize()
      else this.window.maximize()
      return this.window.isMaximized()
    })

    this.handle(WindowChannels.isMaximized, () => this.window.isMaximized())

    // 标题栏的"关闭"按钮：默认隐藏到托盘，并让前端弹出选择。
    // 前端可传入 choice：minimize 仅隐藏；quit 走完整退出。
    ipcMain.handle(WindowChannels.close, (event: IpcMainInvokeEvent, choice?: CloseChoice) => {
      if (!this.allowed(event)) throw new Error('无权执行窗口操作')
      if (choice === 'quit') {
        this.quit()
        return
      }
      this.hideToTray()
    })

    this.handle(WindowChannels.quit, () => this.quit())
  }

  private registerWindowEvents(): void {
    // 窗口标题栏双击最大化事件（无框窗口不会自带）
    this.window.on('maximize', () => this.emitMaximized(true))
    this.window.on('unmaximize', () => this.emitMaximized(false))

    // 拦截窗口原生关闭（Alt+F4 / 系统菜单等）：隐藏到托盘而非销毁。
    this.window.on('close', (event) => {
      if (this.quitting) return
      event.preventDefault()
      this.hideToTray()
    })

    this.window.once('closed', () => {
      this.channels.forEach((channel) => ipcMain.removeHandler(channel))
      this.destroyTray()
    })
  }

  private emitMaximized(value: boolean): void {
    if (!this.window.isDestroyed()) {
      this.window.webContents.send(WindowEvents.maximizedChanged, value)
    }
  }

  private hideToTray(): void {
    if (this.window.isDestroyed()) return
    if (this.window.isMinimized()) this.window.restore()
    this.window.hide()
    this.refreshTrayMenu()
    logger.info('[window-control] hidden to tray')
  }

  private showWindow(): void {
    if (this.window.isDestroyed()) return
    if (this.window.isMinimized()) this.window.restore()
    this.window.show()
    this.window.focus()
    this.refreshTrayMenu()
  }

  /** 完整退出：置 quitting 标志，让 close 拦截器放行，再走 ee-core 的清理流程 */
  private quit(): void {
    this.quitting = true
    app.quit()
  }

  private loadTrayIcon(): NativeImage {
    // public/images/tray.png 会被 builder.json 的 files:["public"] 打进 asar，
    // Electron 对 asar 内的图片读取是透明的，开发与打包环境路径一致。
    const image = nativeImage.createFromPath(getBaseDir() + '/public/images/tray.png')
    if (!image.isEmpty()) return image
    // 兜底：托盘资源缺失时用应用图标，避免 Tray 构造失败。
    return nativeImage.createFromPath(getBaseDir() + '/public/images/logo-32.png')
  }

  private menuTemplate(): MenuItemConstructorOptions[] {
    return [
      {
        label: '显示工作台',
        click: () => this.showWindow(),
      },
      {
        label: '隐藏到托盘',
        click: () => this.hideToTray(),
      },
      { type: 'separator' },
      {
        label: '全部退出',
        click: () => this.quit(),
      },
    ]
  }

  private createTray(): void {
    try {
      const icon = this.loadTrayIcon()
      this.tray = new Tray(icon)
      this.tray.setToolTip('短剧制作工作台')
      this.refreshTrayMenu()
      // Windows 常见交互：单击托盘图标切换显示/隐藏
      this.tray.on('click', () => {
        if (this.window.isVisible()) this.hideToTray()
        else this.showWindow()
      })
      logger.info('[window-control] tray created')
    } catch (error) {
      logger.error('[window-control] failed to create tray', error)
    }
  }

  private refreshTrayMenu(): void {
    if (!this.tray || this.tray.isDestroyed()) return
    this.tray.setContextMenu(Menu.buildFromTemplate(this.menuTemplate()))
  }

  private destroyTray(): void {
    if (this.tray && !this.tray.isDestroyed()) this.tray.destroy()
    this.tray = undefined
  }
}

let controller: WindowControl | undefined

/** 在 window-ready 生命周期中调用一次 */
export function registerWindowControl(window: BrowserWindow): void {
  if (controller) return
  controller = new WindowControl(window)
}
