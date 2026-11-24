/**
 * 窗口控制通道：主进程 / 渲染进程 / preload 桥接共用。
 * 通道名统一以 controller/window/ 开头，兼容 ee-core 的 IPC 分发习惯。
 */
export const WindowChannels = {
  minimize: 'controller/window/minimize',
  toggleMaximize: 'controller/window/toggleMaximize',
  isMaximized: 'controller/window/isMaximized',
  close: 'controller/window/close',
  quit: 'controller/window/quit',
} as const

/** 主进程 -> 渲染进程的状态事件（由 bridge 转发） */
export const WindowEvents = {
  maximizedChanged: 'window:maximized-changed',
} as const

/** 关闭选择：最小化到托盘 / 全部退出 */
export type CloseChoice = 'minimize' | 'quit'

export type WindowOperations = {
  'controller/window/minimize': [undefined, void]
  'controller/window/toggleMaximize': [undefined, boolean]
  'controller/window/isMaximized': [undefined, boolean]
  'controller/window/close': [CloseChoice, void]
  'controller/window/quit': [undefined, void]
}
