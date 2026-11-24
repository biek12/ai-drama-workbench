// Adapted from ElectronEgg v5.0.0 for the isolated renderer.
import { mockIpc } from '../mock/ipc'

const Renderer = window.electron
const nativeIpc = Renderer?.ipcRenderer
const isEE = typeof nativeIpc?.invoke === 'function'
const isElectron = Renderer !== undefined || /\bElectron\//i.test(window.navigator.userAgent)

const ipcMode = isEE ? 'electron' : isElectron ? 'unavailable' : 'mock'
const ipc = isEE ? nativeIpc : ipcMode === 'mock' ? mockIpc : undefined

export { Renderer, ipc, ipcMode, isEE }
