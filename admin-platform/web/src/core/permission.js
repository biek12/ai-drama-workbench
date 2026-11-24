import { createProgress } from '@/plugins/progress'
import router from '@/router'
import { useAppStore, useRouterStore, useUserStore } from '@/store'

const progress = createProgress()
let checkedSession = false

router.beforeEach(async (to) => {
    progress.start()
    const { title } = to.meta
    document.title = title ? `${title} - ${import.meta.env.VITE_TITLE}` : import.meta.env.VITE_TITLE

    const app = useAppStore()
    const user = useUserStore()
    const menus = useRouterStore()

    if (!checkedSession) {
        checkedSession = true
        try {
            await user.getUserInfo()
        } catch {
            user.clearSession()
        }
    }
    if (!user.isLogin) {
        if (to.name === 'login') return true
        return { name: 'login', replace: true, query: { redirect: to.fullPath } }
    }
    if (!app.complete) {
        try {
            await app.init()
        } catch {
            if (to.name === 'login') return true
            return { name: 'login', replace: true }
        }
        if (to.name !== 'login') return { path: to.path, query: to.query, hash: to.hash, replace: true }
    }
    if (to.name === 'login' && menus.indexRoute) return menus.indexRoute
    return true
})

router.afterEach(() => progress.done())
router.onError(() => progress.done())
