<template>
    <form
        class="admin-login"
        @submit.prevent="submit">
        <p class="login-caption">{{ step === 'credentials' ? '使用管理账号登录' : 'Google Authenticator 两步验证' }}</p>
        <template v-if="step === 'credentials'">
            <label for="login-phone">手机号</label>
            <a-input
                id="login-phone"
                v-model:value="phone"
                type="tel"
                autocomplete="username"
                placeholder="请输入手机号"
                size="large"
                required
                :maxlength="20" />
            <label for="login-password">密码</label>
            <a-input-password
                id="login-password"
                v-model:value="password"
                autocomplete="current-password"
                placeholder="请输入密码"
                size="large"
                required
                :maxlength="72" />
        </template>
        <template v-else>
            <div
                v-if="challenge.secret"
                class="enrollment">
                <p>首次登录，请用 Google Authenticator 扫描二维码。</p>
                <img
                    v-if="qr"
                    :src="qr"
                    alt="Google Authenticator 绑定二维码"
                    width="160"
                    height="160" />
                <details>
                    <summary>手动输入密钥</summary>
                    <code>{{ challenge.secret }}</code>
                </details>
            </div>
            <label for="login-otp">六位动态验证码</label>
            <a-input
                id="login-otp"
                ref="codeInput"
                v-model:value="code"
                inputmode="numeric"
                autocomplete="one-time-code"
                placeholder="请输入六位动态验证码"
                size="large"
                required
                :maxlength="6" />
        </template>
        <a-alert
            v-if="error"
            :message="error"
            type="error"
            show-icon
            role="alert" />
        <a-button
            html-type="submit"
            type="primary"
            size="large"
            block
            :loading="loading">
            {{ step === 'credentials' ? '继续' : challenge.secret ? '绑定并登录' : '验证并登录' }}
        </a-button>
        <a-button
            v-if="step !== 'credentials'"
            type="link"
            block
            :disabled="loading"
            @click="resetChallenge">
            返回账号登录
        </a-button>
    </form>
</template>

<script setup>
import { nextTick, onUnmounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import QRCode from 'qrcode'
import { useAppStore, useRouterStore, useUserStore } from '@/store'
import { secureFetch } from '@/utils/secure-fetch'

const route = useRoute()
const router = useRouter()
const app = useAppStore()
const user = useUserStore()
const menus = useRouterStore()
const step = ref('credentials')
const phone = ref('')
const password = ref('')
const code = ref('')
const codeInput = ref(null)
const challenge = ref(null)
const qr = ref('')
const error = ref('')
const loading = ref(false)
const controller = new AbortController()
let expiryTimer

onUnmounted(() => {
    clearTimeout(expiryTimer)
    controller.abort()
})

function resetChallenge() {
    clearTimeout(expiryTimer)
    challenge.value = null
    qr.value = ''
    code.value = ''
    error.value = ''
    step.value = 'credentials'
}

async function authRequest(path, body) {
    const response = await secureFetch(`/api/v1/login${path}`, {
        method: 'POST',
        input: body,
        signal: controller.signal,
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok || !payload.success) {
        const failure = new Error(payload.error?.detail || '登录服务暂时不可用，请稍后重试')
        failure.id = payload.error?.id
        throw failure
    }
    return payload.data
}

async function submit() {
    if (loading.value) return
    error.value = ''
    loading.value = true
    try {
        if (step.value === 'credentials') {
            if (!/^(?:\+86)?1[3-9]\d{9}$/.test(phone.value.trim())) {
                error.value = '请输入有效的中国大陆手机号'
                return
            }
            const result = await authRequest('', { phone: phone.value, password: password.value })
            password.value = ''
            challenge.value = result
            if (result.otpauth)
                qr.value = await QRCode.toDataURL(result.otpauth, { width: 160, margin: 2 }).catch(() => '')
            step.value = 'totp'
            expiryTimer = setTimeout(() => {
                resetChallenge()
                error.value = '验证已超时，请重新登录'
            }, result.expires_in * 1000)
            await nextTick()
            codeInput.value?.focus()
            return
        }
        if (!/^\d{6}$/.test(code.value)) {
            error.value = '请输入六位数字'
            return
        }
        await authRequest('/verify', { challenge: challenge.value.challenge, code: code.value })
        resetChallenge()
        await user.getUserInfo()
        await app.init()
        const target = route.query.redirect
        if (
            typeof target === 'string' &&
            target.startsWith('/') &&
            !target.startsWith('//') &&
            !target.includes('\\')
        ) {
            const destination = router.resolve(target)
            if (destination.name && !['login', 'not-found'].includes(destination.name)) {
                await router.replace(destination)
                return
            }
        }
        if (menus.indexRoute) await router.replace(menus.indexRoute)
        else error.value = '账号暂无可访问的菜单，请联系管理员'
    } catch (failure) {
        if (failure.name === 'AbortError') return
        if (failure.id === 'com.invalid.challenge') resetChallenge()
        code.value = ''
        error.value = failure.message === 'Failed to fetch' ? '无法连接登录服务，请稍后重试' : failure.message
    } finally {
        loading.value = false
    }
}
</script>

<style scoped>
.admin-login {
    display: grid;
    gap: 12px;
}
.login-caption {
    margin: 0 0 8px;
    color: #596579;
}
label {
    font-weight: 600;
}
.enrollment {
    background: #f3f6fb;
    padding: 12px;
    border-radius: 8px;
    text-align: center;
}
.enrollment p {
    margin-bottom: 8px;
}
.enrollment img {
    display: block;
    margin: 0 auto 8px;
}
.enrollment code {
    overflow-wrap: anywhere;
}
</style>
