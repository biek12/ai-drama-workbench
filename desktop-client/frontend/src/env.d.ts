import 'vue-router'

declare global {
  interface Window {
    electron?: {
      ipcRenderer: {
        invoke(channel: string, input?: unknown): Promise<unknown>
        on?(channel: string, listener: (...args: unknown[]) => void): void
        removeListener?(channel: string, listener: (...args: unknown[]) => void): void
      }
    }
  }
}

declare module 'vue-router' {
  interface RouteMeta {
    section?: 'home' | 'production' | 'script-factory' | 'storyboard-entry' | 'personal-assets' | 'style-presets' | 'tasks' | 'settings' | 'account' | 'feedback'
    title?: string
  }
}
