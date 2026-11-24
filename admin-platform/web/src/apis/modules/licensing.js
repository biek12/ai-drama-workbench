import { useUserStore } from '@/store'
import router from '@/router'
import { secureFetch } from '@/utils/secure-fetch'

const base = '/api/v1/admin'

export async function licensingRequest(path, { query, input, key } = {}) {
    const url = new URL(base + path, location.origin)
    if (query) url.search = new URLSearchParams(query)
    const response = await secureFetch(url, {
        method: input === undefined ? 'GET' : 'POST',
        input,
        idempotencyKey: key,
        signal: AbortSignal.timeout(15000),
    })
    const reply = await response.json().catch(() => null)
    if (response.status === 401) {
        useUserStore().clearSession()
        void router.replace({ name: 'login', query: { redirect: router.currentRoute.value.fullPath } })
    }
    if (!response.ok || reply?.code !== 'OK') {
        const error = new Error(reply?.msg || reply?.error?.detail || '请求失败，请稍后重试')
        error.code = reply?.code
        throw error
    }
    return reply.data
}

