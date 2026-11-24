// 自定义标题栏 -> 主进程的窗口控制封装。
// 仅在 Electron 环境可用；Web / mock 模式下调用会抛出可读错误。
import { WindowChannels, WindowEvents } from '../../../shared/window'
import type { WindowOperations } from '../../../shared/window'
import { ipc, ipcMode, isEE } from '../utils/ipcRenderer.js'

type Channel = keyof WindowOperations

/** ipc 从 JS 模块推导出的类型较窄，这里按实际的桥接形状补充事件方法 */
interface WindowBridge {
  invoke(channel: string, input?: unknown): Promise<unknown>
  on?(channel: string, listener: (...args: unknown[]) => void): void
  removeListener?(channel: string, listener: (...args: unknown[]) => void): void
}

function bridge(): WindowBridge | undefined {
  return ipc as WindowBridge | undefined
}

async function request<C extends Channel>(
  channel: C,
  input?: WindowOperations[C][0],
): Promise<WindowOperations[C][1]> {
  if (!ipc || isEE !== true) {
    throw new Error('窗口控制仅在桌面版可用')
  }
  return await ipc.invoke(channel, input) as WindowOperations[C][1]
}

export const windowApi = {
  available: isEE && ipcMode === 'electron',

  minimize(): Promise<void> {
    return request(WindowChannels.minimize)
  },

  toggleMaximize(): Promise<boolean> {
    return request(WindowChannels.toggleMaximize)
  },

  isMaximized(): Promise<boolean> {
    return request(WindowChannels.isMaximized)
  },

  close(choice: 'minimize' | 'quit'): Promise<void> {
    return request(WindowChannels.close, choice)
  },

  quit(): Promise<void> {
    return request(WindowChannels.quit)
  },

  /** 监听主进程推送的最大化状态变化，返回取消监听的函数 */
  onMaximizedChanged(listener: (maximized: boolean) => void): () => void {
    const ipcBridge = bridge()
    if (!ipcBridge || typeof ipcBridge.on !== 'function') return () => {}
    const wrapped = (value: unknown) => listener(Boolean(value))
    ipcBridge.on(WindowEvents.maximizedChanged, wrapped)
    return () => {
      if (typeof ipcBridge.removeListener === 'function') {
        ipcBridge.removeListener(WindowEvents.maximizedChanged, wrapped)
      }
    }
  },
}
