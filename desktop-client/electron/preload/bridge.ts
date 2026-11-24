// Adapted from ElectronEgg v5.0.0 for isolated renderer contexts.
import { contextBridge, ipcRenderer } from 'electron'

const channels = new Set([
  'controller/example/test',
  'controller/auth/deviceInfo',
  'controller/auth/status',
  'controller/auth/activate',
  'controller/auth/switchLicense',
  'controller/auth/logout',
  'controller/auth/resetUnreadableCredentials',
  'controller/auth/devices',
  'controller/auth/unbindEligibility',
  'controller/auth/requestUnbind',
  'controller/auth/unbindRequests',
  'controller/quota/wallets',
  'controller/quota/ledger',
  'controller/quota/entry',
  'controller/quota/redeem',
  'controller/app/notices',
  'controller/app/notice',
  'controller/issues/list',
  'controller/issues/get',
  'controller/issues/create',
  'controller/issues/message',
  'controller/settings/get',
  'controller/settings/update',
  'controller/settings/getReportProfile',
  'controller/settings/updateReportProfile',
  'controller/settings/previewCleanup',
  'controller/settings/executeCleanup',
  'controller/settings/aiBalance',
  'controller/settings/openRecharge',
  'controller/fs/pickDirectory',
  'controller/media/readLibrary',
  'controller/media/openWorkDirectory',
  'controller/media/pickWorkDirectory',
  'controller/media/getDrama',
  'controller/media/previewEpisode',
  'controller/media/saveDramaTitle',
  'controller/materials/inspect',
  'controller/materials/previewPoster',
  'controller/materials/overviewVersions',
  'controller/materials/selectOverviewVersion',
  'controller/materials/analyzeNovel',
  'controller/materials/saveNovel',
  'controller/materials/searchNovel',
  'controller/materials/openDramaDirectory',
  'controller/materials/list',
  'controller/materials/start',
  'controller/materials/check',
  'controller/materials/open',
  'controller/materials/revealQualification',
  'controller/materials/storyboardProgress',
  'controller/materials/readStoryboard',
  'controller/materials/getStoryboardProject',
  'controller/materials/saveStoryboardProject',
  'controller/materials/quoteShotVideo',
  'controller/materials/confirmShotVideo',
  'controller/materials/discardShotVideo',
  'controller/materials/previewShotVideo',
  'controller/jianying/findInputs',
  'controller/jianying/getTarget',
  'controller/jianying/rescanTarget',
  'controller/jianying/pickDraftDirectory',
  'controller/production/startTranscode',
  'controller/production/controlTranscode',
  'controller/production/retryTranscode',
  'controller/production/startDraft',
  'controller/production/quoteDraft',
  'controller/production/startQuotedDraft',
  'controller/production/discardDraftQuote',
  'controller/production/list',
  'controller/production/openOutput',
  'controller/app/version',
  'controller/app/checkUpdate',
  // 自定义标题栏 / 托盘窗口控制
  'controller/window/minimize',
  'controller/window/toggleMaximize',
  'controller/window/isMaximized',
  'controller/window/close',
  'controller/window/quit',
])

/** 允许渲染进程监听的主进程事件（当前仅窗口最大化状态） */
const eventChannels = new Set([
  'window:maximized-changed',
])

type EventListener = (...args: unknown[]) => void

/** 保存「渲染进程回调 -> ipcRenderer 包装函数」的映射，保证 removeListener 成对 */
const wrappedListeners = new WeakMap<EventListener, (...args: unknown[]) => void>()

contextBridge.exposeInMainWorld('electron', {
  ipcRenderer: {
    invoke(channel: string, input?: unknown): Promise<unknown> {
      if (!channels.has(channel)) {
        return Promise.reject(new Error('该 IPC 通道未开放'))
      }
      return ipcRenderer.invoke(channel, input)
    },
    on(channel: string, listener: EventListener): void {
      if (!eventChannels.has(channel)) return
      const wrapped = (_event: unknown, ...args: unknown[]) => listener(...args)
      wrappedListeners.set(listener, wrapped)
      ipcRenderer.on(channel, wrapped)
    },
    removeListener(channel: string, listener: EventListener): void {
      if (!eventChannels.has(channel)) return
      const wrapped = wrappedListeners.get(listener)
      if (!wrapped) return
      ipcRenderer.removeListener(channel, wrapped)
      wrappedListeners.delete(listener)
    },
  },
})
