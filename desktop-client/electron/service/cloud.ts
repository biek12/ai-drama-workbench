import { app } from 'electron'
import { createHash, webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core'

const suite = new CipherSuite({ kem: new DhkemP256HkdfSha256(), kdf: new HkdfSha256(), aead: new Aes256Gcm() })
const info = Buffer.from('drama-api:hpke:v1')
let serverKey: { origin: string; pending: Promise<CryptoKey> } | undefined

export interface RequestIdentity {
  public_key: string
  key_id: string
  code: string
  device_id?: string
  license_id?: string
  session_id?: string
}

export interface CloudOptions {
  input?: unknown
  key?: string
  query?: URLSearchParams
  list?: boolean
}

async function loadServerKey(url: URL): Promise<CryptoKey> {
  const response = await fetch(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) })
  if (!response.ok) throw new CloudError('工作台加密服务不可用，请检查服务版本', 'SECURE_API_UNAVAILABLE')
  const { version, key } = await response.json()
  if (version !== 1 || typeof key !== 'string' || key.length !== 87) {
    throw new CloudError('工作台加密公钥无效', 'INVALID_RESPONSE')
  }
  const pinned = process.env.DRAMA_DESKTOP_HPKE_PUBLIC_KEY?.trim()
  if (pinned && key !== pinned) throw new CloudError('工作台加密公钥与发布配置不匹配', 'INVALID_RESPONSE')
  return suite.kem.deserializePublicKey(Buffer.from(key, 'base64url'))
}

export class CloudError extends Error {
  constructor(message: string, readonly code: string, readonly requestId?: string) {
    super(message)
  }
}

function localServiceOrigin(): string {
  try {
    const value = readFileSync(path.join(app.getAppPath(), 'run', 'desktop-api.local'), 'utf8').trim()
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(value)) {
      throw new CloudError('本地工作台服务地址格式无效', 'API_UNCONFIGURED')
    }
    return value
  } catch (error) {
    if (error instanceof CloudError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'http://127.0.0.1:8040'
    throw new CloudError('无法读取本地工作台服务地址', 'API_UNCONFIGURED')
  }
}

export function desktopApiBase(): URL {
  const value = process.env.DRAMA_DESKTOP_API_URL || (app.isPackaged ? '' : localServiceOrigin())
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new CloudError('尚未配置工作台云服务', 'API_UNCONFIGURED')
  }
  const loopback = !app.isPackaged && url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((!loopback && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    throw new CloudError('工作台云服务地址无效', 'API_UNCONFIGURED')
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/api/v1/desktop/'
  return url
}

export async function cloudRequest<T>(base: URL, resource: string, options: CloudOptions & {
  token?: string
  device: RequestIdentity
  prove: (message: Buffer) => string
}): Promise<T> {
  const url = new URL(resource, base)
  const gateway = new URL('../secure', base)
  let reply, status
  try {
    const keyURL = new URL('../secure-key', base)
    if (serverKey?.origin !== keyURL.href) {
      const pending = loadServerKey(keyURL).catch((error: unknown) => {
        if (serverKey?.pending === pending) serverKey = undefined
        throw error
      })
      serverKey = { origin: keyURL.href, pending }
    }
    const sender = await suite.createSenderContext({ recipientPublicKey: await serverKey.pending, info })
    const enc = Buffer.from(sender.enc).toString('base64url')
    const device = options.device
    const binding = [device.key_id, device.code, device.device_id, device.license_id, device.session_id, options.token].join('\n')
    const label = options.token ? 'license:' + createHash('sha256').update(binding).digest('hex') : 'bootstrap'
    const data = { query: options.query?.toString(), input: options.input, idempotency_key: options.key }
    let sessionData: string | undefined
    if (options.token) {
      const key = await webcrypto.subtle.importKey('raw', await sender.export(Buffer.from('request:' + label), 32), 'AES-GCM', false, ['encrypt'])
      const iv = webcrypto.getRandomValues(new Uint8Array(12))
      const sealed = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: info }, key, Buffer.from(JSON.stringify(data)))
      sessionData = Buffer.concat([iv, Buffer.from(sealed)]).toString('base64url')
    }
    const payload = JSON.stringify({
      method: options.input === undefined ? 'GET' : 'POST', path: url.pathname,
      token: options.token, timestamp: Math.floor(Date.now() / 1000), device,
      ...(sessionData ? { session_data: sessionData } : data),
    })
    const proof = options.prove(Buffer.from(`drama-device-request:v1\n${enc}\n${payload}`))
    const ciphertext = await sender.seal(Buffer.from(JSON.stringify({ payload, proof })))
    const response = await fetch(gateway, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 1, enc, ciphertext: Buffer.from(ciphertext).toString('base64url') }),
      redirect: 'error', signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) {
      if (response.status === 400) serverKey = undefined
      if (response.status === 429) throw new CloudError('请求过于频繁，请稍后重试', 'RATE_LIMITED')
      throw new CloudError('加密请求失败，请重试', 'SECURE_API_UNAVAILABLE')
    }
    const wire = await response.json()
    const key = await webcrypto.subtle.importKey('raw', await sender.export(Buffer.from('response:' + label), 32), 'AES-GCM', false, ['decrypt'])
    const bytes = Buffer.from(wire.ciphertext, 'base64url')
    const decoded = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: info }, key, bytes.subarray(12))
    const inner = JSON.parse(Buffer.from(decoded).toString('utf8'))
    reply = inner.body
    status = inner.status
  } catch (error) {
    if (error instanceof CloudError) throw error
    throw new CloudError('无法连接工作台云服务，请检查网络后重试', 'NETWORK_ERROR')
  }
  if (status < 200 || status >= 300) {
    const code = typeof reply?.code === 'string' ? reply.code :
      status === 429 ? 'RATE_LIMITED' : 'CLOUD_ERROR'
    throw new CloudError(typeof reply?.msg === 'string' ? reply.msg :
      status === 429 ? '请求过于频繁，请稍后重试' : `服务暂不可用（HTTP ${status}）`,
      code, reply?.request_id)
  }
  if (reply?.code !== 'OK' || (options.list ? !Array.isArray(reply.list) : !Object.hasOwn(reply, 'data'))) {
    throw new CloudError('云服务返回的数据无效，请稍后重试', 'INVALID_RESPONSE')
  }
  return (options.list ? reply : reply.data) as T
}

