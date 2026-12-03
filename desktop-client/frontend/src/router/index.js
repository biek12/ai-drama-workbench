// Adapted from ElectronEgg v5.0.0 for the workbench.
import { createRouter, createWebHashHistory } from 'vue-router'
import { nextTick } from 'vue'
import { useLoadingStore } from '../stores/loading'
import { usePreviewStore } from '../stores/preview'
import { useLicenseStore } from '../stores/license'
import { RouteName } from './names'
import routerMap from './routerMap.js'
import { isEE } from '../utils/ipcRenderer.js'

const appTitle = import.meta.env.VITE_TITLE || '短剧制作工作台'

/** @param {import('pinia').Pinia} pinia */
export function createAppRouter(pinia) {
  const router = createRouter({ history: createWebHashHistory(), routes: routerMap })
  const loading = useLoadingStore(pinia)
  /** @type {{ to: import('vue-router').RouteLocationNormalized, end: () => void } | undefined} */
  let pending

  /** @param {import('vue-router').RouteLocationNormalized} to */
  function finishNavigation(to) {
    if (!pending || pending.to !== to) return
    const { end } = pending
    pending = undefined
    // Let the arriving page start its data requests before releasing the navigation.
    void nextTick(end)
  }

  router.beforeEach((to, from) => {
    const previous = pending
    pending = to.path === from.path ? undefined : { to, end: loading.begin() }
    previous?.end()
  })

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
    if (['script-factory', 'storyboard-entry', 'personal-assets', 'style-presets'].includes(String(to.meta.section)) && !auth.active) return { name: RouteName.accountLicense }
    if (to.name === RouteName.home && !auth.active) return { name: RouteName.accountLicense }
  })

  router.afterEach((to, from, failure) => {
    finishNavigation(to)
    if (!failure) {
      document.title = to.meta.title ? to.meta.title + ' · ' + appTitle : appTitle
      if (to.path !== from.path) {
        const pageContent = document.querySelector('.page-content')
        if (pageContent) pageContent.scrollTop = 0
      }
    }
  })
  router.onError((_error, to) => finishNavigation(to))

  return router
}
