import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core'

const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() })
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const info = encoder.encode('drama-api:hpke:v1')

function base64url(bytes) {
    const view = new Uint8Array(bytes)
    let binary = ''
    for (let offset = 0; offset < view.length; offset += 8192) {
        binary += String.fromCharCode(...view.subarray(offset, offset + 8192))
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function decode(value) {
    return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0))
}

async function loadServerKey() {
    const response = await fetch('/api/v1/secure-key', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) })
    if (!response.ok) throw new Error('加密服务暂不可用，请稍后重试')
    const { version, key } = await response.json()
    if (version !== 1 || typeof key !== 'string' || key.length !== 87) throw new Error('服务端加密公钥无效')
    return suite.kem.deserializePublicKey(decode(key))
}

let serverKey

export async function secureFetch(target, { method = 'GET', input, idempotencyKey, signal } = {}) {
    if (!globalThis.crypto?.subtle) throw new Error('请通过 HTTPS 或本机地址访问管理平台')
    const url = new URL(target, location.origin)
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/v1/')) throw new Error('接口地址无效')
    serverKey ??= loadServerKey().catch((error) => {
        serverKey = undefined
        throw error
    })
    const sender = await suite.createSenderContext({ recipientPublicKey: await serverKey, info })
    const payload = JSON.stringify({
        method, path: url.pathname, query: url.search.slice(1), input,
        idempotency_key: idempotencyKey, timestamp: Math.floor(Date.now() / 1000),
    })
    const ciphertext = await sender.seal(encoder.encode(JSON.stringify({ payload })))
    const response = await fetch('/api/v1/secure', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        cache: 'no-store', redirect: 'error', signal: signal ?? AbortSignal.timeout(15000),
        body: JSON.stringify({ version: 1, enc: base64url(sender.enc), ciphertext: base64url(ciphertext) }),
    })
    if (!response.ok) {
        if (response.status === 400) serverKey = undefined
        throw new Error(response.status === 429 ? '请求过于频繁，请稍后重试' : '加密请求失败，请重试')
    }
    const wire = await response.json()
    const bytes = decode(wire.ciphertext)
    const key = await crypto.subtle.importKey('raw', await sender.export(encoder.encode('response:bootstrap'), 32), 'AES-GCM', false, ['decrypt'])
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: info }, key, bytes.subarray(12))
    const { status, body } = JSON.parse(decoder.decode(plain))
    return { status, ok: status >= 200 && status < 300, json: async () => body }
}
