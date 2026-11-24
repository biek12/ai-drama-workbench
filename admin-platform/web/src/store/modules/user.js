import { defineStore } from 'pinia'
import apis from '@/apis'

import useAppStore from './app'
import useMultiTab from './multiTab'
import useRouter from './router'

const useUserStore = defineStore('user', {
    state: () => ({
        userInfo: null,
        permission: [],
    }),
    getters: {
        isLogin: (state) => !!state.userInfo,
    },
    actions: {
        async logout() {
            if (this.isLogin) await apis.user.logout()
            this.clearSession()
        },
        clearSession() {
            const router = useRouter()
            router.removeDynamicRoutes()
            router.$reset()
            useAppStore().$reset()
            useMultiTab().$reset()
            this.$reset()
        },
        async getUserInfo() {
            const result = await apis.user.getUserDetail()
            if (!result.success || !result.data) throw new Error('无法读取管理员资料')
            this.userInfo = result.data
            return result
        },
    },
})

export default useUserStore
