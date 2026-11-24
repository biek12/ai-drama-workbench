import { message } from 'ant-design-vue'
import jschardet from 'jschardet'
import XYHttp from 'xy-http'
import axios, { AxiosError } from 'axios'
import { config } from '@/config'
import { secureFetch } from './secure-fetch'

import { useUserStore } from '@/store'
import router from '@/router'

const MSG_ERROR_KEY = Symbol('GLOBAL_ERROR')

const options = {
    enableAbortController: true,
    interceptorRequestCatch: () => {},
    interceptorResponse: (response) => {
        // 错误处理
        const { success, msg = 'Network Error' } = response.data || {}
        if (![true].includes(success)) {
            message.error({
                content: msg,
                key: MSG_ERROR_KEY,
            })
        }
    },
    interceptorResponseCatch: (err) => {
        const user = useUserStore()
        if (err.response?.status === 401) {
            const wasLoggedIn = user.isLogin
            user.clearSession()
            if (wasLoggedIn) void router.replace({ name: 'login' })
        } else {
            message.error({ content: err.response?.data?.error?.detail || '请求失败，请稍后重试', key: MSG_ERROR_KEY })
        }
    },
}

/**
 * 读取文件
 */
class ReadFile extends XYHttp {
    constructor() {
        super({
            baseURL: '',
            responseType: 'blob',
            transformResponse: [
                async (data) => {
                    const encoding = await this._encoding(data)
                    return new Promise((resolve) => {
                        let reader = new FileReader()
                        reader.readAsText(data, encoding)
                        reader.onload = function () {
                            resolve(reader.result)
                        }
                    })
                },
            ],
        })
    }

    /**
     * 文本编码
     * @param data
     * @returns {Promise<unknown>}
     * @private
     */
    _encoding(data) {
        return new Promise((resolve) => {
            let reader = new FileReader()
            reader.readAsBinaryString(data)
            reader.onload = function () {
                resolve(jschardet.detect(reader?.result).encoding)
            }
        })
    }
}

const basic = new XYHttp({
    ...options,
    baseURL: config('http.apiBasic'),
    adapter: async (requestConfig) => {
        const url = new URL(axios.getUri(requestConfig), location.origin)
        if (!url.pathname.startsWith('/api/v1/')) return axios.getAdapter('xhr')(requestConfig)
        const response = await secureFetch(url, {
            method: requestConfig.method.toUpperCase(),
            input: requestConfig.data === undefined ? undefined : JSON.parse(requestConfig.data),
            signal: requestConfig.signal,
        })
        const result = { data: await response.json(), status: response.status, statusText: '', headers: {}, config: requestConfig }
        if (!response.ok) throw new AxiosError('服务请求失败', AxiosError.ERR_BAD_REQUEST, requestConfig, undefined, result)
        return result
    },
})

const readFile = new ReadFile()

export default {
    basic,
    readFile,
}
