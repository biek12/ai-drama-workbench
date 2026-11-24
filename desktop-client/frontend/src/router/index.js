// Adapted from ElectronEgg v5.0.0 for the workbench.
import { createRouter, createWebHashHistory } from 'vue-router'
import { usePreviewStore } from '../stores/preview'
import { useLicenseStore } from '../stores/license'
import { RouteName } from './names'
import routerMap from './routerMap.js'
import { isEE } from '../utils/ipcRenderer.js'

const appTitle = import.meta.env.VITE_TITLE || '短剧制作工作台'

/** @param {import('pinia').Pinia} pinia */
export function createAppRouter(pinia) {
  const router = createRouter({ history: createWebHashHistory(), routes: routerMap })

  router.beforeEach(async (to) => {
    const preview = usePreviewStore(pinia)
    const auth = useLicenseStore(pinia)
    if (isEE && !auth.initialized) await auth.verify()
    if (preview.active || (isEE && to.meta.section === 'settings')) return
    if (to.name === RouteName.activation) {
      if (auth.authorization) return { name: auth.active ? RouteName.home : RouteName.accountLicense }
      return
    }
    if (!auth.authorization) return { name: RouteName.activation }
    if (to.meta.section === 'production' && !auth.active) return { name: RouteName.accountLicense }
    if (to.name === RouteName.home && !auth.active) return { name: RouteName.accountLicense }
  })

  router.afterEach((to) => {
    document.title = to.meta.title ? to.meta.title + ' · ' + appTitle : appTitle
  })

  return router
}
