import { safeStorage } from 'electron'
import {
  createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign,
} from 'node:crypto'
import type { Authorization, CloudIssue, CloudIssueDetails, CloudPage, DeviceProfile, Eligibility, LedgerEntry, LedgerPage, LicenseDevice, QuotaUnit, RedemptionResult, ServiceNotice, UnbindRequest, Wallet } from '../../shared/licensing'
import { CloudError, cloudRequest, desktopApiBase } from './cloud'
import type { CloudOptions } from './cloud'
import { makeDeviceProfile, readBoardFirmware } from './device-hardware'
import { clearLicenseSecrets, readLicenseSecret, saveLicenseSecret } from './settings-store'

interface Challenge {
  challenge_id: string
  nonce: string
  signing_context: string
}

interface Tokens {
  session_id: string
  access_token: string
  refresh_token: string
  expires_at: string
}

interface AuthResponse extends Authorization { session: Tokens }

interface Access extends Tokens {
  binding: { device_id: string; license_id: string; code: string }
}

type Purpose = 'activate' | 'switch' | 'refresh' | 'recover'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const tokenPattern = /^[A-Za-z0-9_-]{43}$/

function id(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) {
    throw new CloudError('资源编号无效', 'INVALID_INPUT')
  }
  return value
}

function lostSession(error: unknown): boolean {
  return error instanceof CloudError && ['SESSION_EXPIRED', 'DEVICE_UNBOUND', 'LICENSE_REVOKED'].includes(error.code)
}

function publicKeyId(key: Buffer): string {
  const digest = createHash('sha1')
    .update(Buffer.from('6ba7b8129dad11d180b400c04fd430c8', 'hex')).update(key).digest()
  digest[6] = (digest[6]! & 0x0f) | 0x50
  digest[8] = (digest[8]! & 0x3f) | 0x80
  const hex = digest.subarray(0, 16).toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

async function requireStorage(): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable()) ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new CloudError('系统凭证库不可用，请解锁凭证库后重试', 'CREDENTIAL_STORAGE_UNAVAILABLE')
  }
}

async function getSecret(slot: string): Promise<string | undefined> {
  const data = readLicenseSecret(slot)
  if (!data) return
  await requireStorage()
  try {
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(data))
    return result
  } catch (error) {
    if (error instanceof Error && error.message.includes('safeStorage.decryptStringAsync is temporarily unavailable')) {
      throw new CloudError('系统凭证库不可用，请解锁凭证库后重试', 'CREDENTIAL_STORAGE_UNAVAILABLE')
    }
    throw new CloudError('本机保存的授权凭证无法解密，请检查系统账户或重置本机凭证', 'CREDENTIAL_UNREADABLE')
  }
}

async function putSecret(slot: string, value: string | null): Promise<void> {
  await requireStorage()
  saveLicenseSecret(slot, value === null ? null : await safeStorage.encryptStringAsync(value))
}

class Licensing {
  private pending: Promise<unknown> = Promise.resolve()
  private access?: Access
  private deviceKey?: ReturnType<typeof createPrivateKey>
  private hardware?: DeviceProfile

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation)
    this.pending = result.catch(() => undefined)
    return result
  }

  private async key() {
    if (this.deviceKey) return this.deviceKey
    await requireStorage()
    const saved = await getSecret('device-key')
    if (saved) {
      try {
        this.deviceKey = createPrivateKey(saved)
        if (this.deviceKey.asymmetricKeyType !== 'ed25519') throw new Error('Invalid device key')
      } catch {
        this.deviceKey = undefined
        throw new CloudError('本机设备密钥无法读取，请重置本机凭证', 'CREDENTIAL_UNREADABLE')
      }
    } else {
      const { privateKey } = generateKeyPairSync('ed25519')
      await putSecret('device-key', privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())
      this.deviceKey = privateKey
    }
    return this.deviceKey
  }

  private async publicKey(): Promise<Buffer> {
    return createPublicKey(await this.key()).export({ format: 'der', type: 'spki' }).subarray(-32)
  }

  private async deviceProfile(): Promise<DeviceProfile | undefined> {
    if (this.hardware) return this.hardware
    const firmware = await readBoardFirmware()
    if (!firmware) return
    try {
      let salt = await getSecret('device-code-salt')
      if (!salt) {
        salt = randomBytes(32).toString('base64url')
        await putSecret('device-code-salt', salt)
      }
      this.hardware = makeDeviceProfile(firmware, Buffer.from(salt, 'base64url'))
      return this.hardware
    } catch (error) {
      if (!(error instanceof CloudError)) throw error
      return undefined
    }
  }

  async deviceInfo(): Promise<string> {
    const profile = await this.deviceProfile()
    if (profile) return profile.device_code
    return publicKeyId(await this.publicKey())
  }

  private slot(): string {
    return 'refresh:' + desktopApiBase().href
  }

  private async request<T>(resource: string, options: CloudOptions = {}, access?: Access): Promise<T> {
    const privateKey = await this.key()
    const publicKey = await this.publicKey()
    return cloudRequest<T>(desktopApiBase(), resource, {
      ...options, token: access?.access_token,
      device: {
        public_key: publicKey.toString('base64url'), key_id: publicKeyId(publicKey),
        code: access?.binding.code ?? this.hardware?.device_code ?? '',
        device_id: access?.binding.device_id, license_id: access?.binding.license_id, session_id: access?.session_id,
      },
      prove: (data) => sign(null, data, privateKey).toString('base64url'),
    })
  }

  private async proof(purpose: Purpose, value?: string) {
    const device_public_key = (await this.publicKey()).toString('base64url')
    const result = await this.request<Challenge>('auth/challenges', {
      input: { purpose, device_public_key },
    })
    const challenge_id = id(result.challenge_id)
    const context = ['drama-desktop:v1', purpose, challenge_id, result.nonce, device_public_key].join('\n')
    if (!tokenPattern.test(result.nonce) || result.signing_context !== context) {
      throw new CloudError('设备验证挑战无效，请重试', 'INVALID_RESPONSE')
    }
    const hash = createHash('sha256').update(value ?? device_public_key).digest('hex')
    const proof = sign(null, Buffer.from(context + '\n' + hash), await this.key()).toString('base64url')
    return { challenge_id, proof, device_public_key }
  }

  private async accept(data: AuthResponse): Promise<Authorization> {
    const { license, device, session } = data
    if (!session || !tokenPattern.test(session.access_token) || !tokenPattern.test(session.refresh_token) ||
        !uuid.test(session.session_id) || !Number.isFinite(Date.parse(session.expires_at)) ||
        !license || !device) {
      throw new CloudError('云服务返回的凭证无效', 'INVALID_RESPONSE')
    }
    await putSecret(this.slot(), session.refresh_token)
    this.access = { ...session, binding: { device_id: device.device_id, license_id: license.license_id, code: device.device_code || '' } }
    return { license, device }
  }

  private async clear(): Promise<void> {
    this.access = undefined
    await putSecret(this.slot(), null)
  }

  async resetUnreadableCredentials(): Promise<null> {
    await requireStorage()
    try {
      if (readLicenseSecret('device-key')) await this.key()
    } catch (error) {
      if (!(error instanceof CloudError) || error.code !== 'CREDENTIAL_UNREADABLE') throw error
      clearLicenseSecrets()
      this.deviceKey = undefined
      this.hardware = undefined
      this.access = undefined
      return null
    }
    const slot = this.slot()
    try {
      await getSecret(slot)
    } catch (error) {
      if (!(error instanceof CloudError) || error.code !== 'CREDENTIAL_UNREADABLE') throw error
      saveLicenseSecret(slot, null)
      this.access = undefined
      return null
    }
    throw new CloudError('本机凭证可读取，无需重置', 'INVALID_INPUT')
  }

  async activate(value: unknown, switching: boolean): Promise<Authorization> {
    if (typeof value !== 'string' || !value.trim() || value.length > 100) {
      throw new CloudError('请输入有效的卡密', 'INVALID_INPUT')
    }
    await requireStorage()
    const key = value.trim()
    const old = switching ? await this.ensureAccess() : undefined
    const device_profile = await this.deviceProfile()
    const proof = await this.proof(switching ? 'switch' : 'activate', key)
    const result = await this.request<AuthResponse>(switching ? 'auth/license-switches' : 'auth/activations', {
      input: { ...proof, [switching ? 'new_license_key' : 'license_key']: key, device_summary: device_profile?.system.os_summary, device_profile },
    }, old)
    const authorization = await this.accept(result)
    if (old) {
      await this.request('auth/sessions/revoke', { input: { session_id: old.session_id } }, old).catch(() => undefined)
    }
    return authorization
  }

  private async refresh(): Promise<Authorization | null> {
    const refresh_token = await getSecret(this.slot())
    if (!refresh_token) return null
    try {
      const device_profile = await this.deviceProfile()
      const proof = await this.proof('refresh', refresh_token)
      const data = await this.request<AuthResponse>('auth/sessions/refresh', {
        input: { ...proof, refresh_token, device_profile },
      })
      return await this.accept(data)
    } catch (error) {
      if (lostSession(error)) await this.clear()
      throw error
    }
  }

  async status(): Promise<Authorization | null> {
    if (!this.access) return this.refresh()
    return this.authed<Authorization>('license')
  }

  async recover(): Promise<Authorization | null> {
    try {
      const current = await this.status()
      if (current) return current
    } catch (error) {
      if (!(error instanceof CloudError) || !['SESSION_EXPIRED', 'CREDENTIAL_UNREADABLE'].includes(error.code)) throw error
    }
    if (!readLicenseSecret('device-key')) return null
    const device_profile = await this.deviceProfile()
    const proof = await this.proof('recover')
    const data = await this.request<AuthResponse>('auth/sessions/recover', { input: { ...proof, device_profile } })
    return this.accept(data)
  }

  private async ensureAccess(): Promise<Access> {
    if (!this.access || Date.parse(this.access.expires_at) <= Date.now() + 15000) {
      if (!await this.refresh() || !this.access) {
        throw new CloudError('当前没有可用的授权会话', 'SESSION_EXPIRED')
      }
    }
    return this.access
  }

  private async authed<T>(resource: string, options: CloudOptions = {}): Promise<T> {
    let access = await this.ensureAccess()
    const send = () => this.request<T>(resource, options, access)
    try {
      return await send()
    } catch (error) {
      if (!lostSession(error)) throw error
      if (error instanceof CloudError && error.code !== 'SESSION_EXPIRED') {
        await this.clear()
        throw error
      }
      if (!await this.refresh() || !this.access) throw error
      access = this.access
      return send()
    }
  }

  async logout(): Promise<null> {
    if (!this.access && !(await getSecret(this.slot()))) return null
    try {
      const access = await this.ensureAccess()
      await this.request('auth/sessions/revoke', { input: { session_id: access.session_id } }, access)
    } catch (error) {
      if (!lostSession(error)) throw error
    }
    await this.clear()
    return null
  }

  devices(): Promise<LicenseDevice[]> { return this.authed('devices') }
  unbindRequests(): Promise<UnbindRequest[]> { return this.authed('device-unbind-requests') }
  eligibility(device: unknown): Promise<Eligibility> { return this.authed(`devices/${id(device)}/unbind-eligibility`) }

  requestUnbind(input: { device_id: string; reason: string; expected_revision: number; request_id: string }): Promise<UnbindRequest> {
    if (typeof input?.reason !== 'string' || !input.reason.trim() || Array.from(input.reason.trim()).length > 500 ||
        !Number.isInteger(input.expected_revision)) {
      throw new CloudError('请填写解绑原因，最多 500 字', 'INVALID_INPUT')
    }
    const { reason, expected_revision } = input
    return this.authed('device-unbind-requests', {
      key: id(input.request_id), input: { device_id: id(input.device_id), reason, expected_revision },
    })
  }

  wallets(): Promise<Wallet[]> { return this.authed('wallets') }

  notices(version: string): Promise<ServiceNotice[]> {
    return this.authed('notices', { query: new URLSearchParams({ client_version: version }) })
  }

  notice(noticeId: string, version: string): Promise<ServiceNotice> {
    return this.authed('notices/' + id(noticeId), { query: new URLSearchParams({ client_version: version }) })
  }

  redeem(input: { redemption_code: string; request_id: string }): Promise<RedemptionResult> {
    const code = typeof input?.redemption_code === 'string' ? input.redemption_code.trim().toUpperCase() : ''
    if (!/^RC-[A-Z2-7]{32}$/.test(code)) throw new CloudError('请输入有效的充值码', 'INVALID_INPUT')
    return this.authed('redemptions', { key: id(input.request_id), input: { redemption_code: code } })
  }

  latestUpdate(query: URLSearchParams): Promise<unknown> { return this.request('updates/latest', { query }) }

  materialCloud<T>(resource: string, options: CloudOptions = {}): Promise<T> {
    return this.run(() => this.authed<T>(resource, options))
  }

  currentLicenseID(): string | undefined { return this.access?.binding.license_id }

  productionCloud<T>(licenseID: string, resource: string, options: CloudOptions = {}): Promise<T> {
    return this.run(async () => {
      if ((await this.ensureAccess()).binding.license_id !== licenseID) {
        throw new CloudError('任务授权已切换，请切回原授权后重试', 'LICENSE_CHANGED')
      }
      return this.authed<T>(resource, options)
    })
  }

  ledger(input?: { unit?: QuotaUnit; cursor?: string }): Promise<LedgerPage> {
    const query = new URLSearchParams()
    if (input?.unit === 'cny_micros') query.set('unit', input.unit)
    if (typeof input?.cursor === 'string' && input.cursor.length <= 180) query.set('cursor', input.cursor)
    return this.authed('ledger/entries', { query, list: true })
  }

  entry(entry: unknown): Promise<LedgerEntry> { return this.authed(`ledger/entries/${id(entry)}`) }

  issues(page: number): Promise<CloudPage<CloudIssue>> {
    const query = new URLSearchParams({ page: String(Number.isInteger(page) && page > 0 ? page : 1) })
    return this.authed('issues', { query })
  }
  issue(issueID: unknown): Promise<CloudIssueDetails> { return this.authed(`issues/${id(issueID)}`) }

  createIssue(input: { description: string; task_id?: string; request_id: string }): Promise<CloudIssue> {
    return this.authed('issues', { key: id(input?.request_id), input: {
      description: input.description, category: input.task_id ? 'task' : 'other',
      related: input.task_id ? { task_id: id(input.task_id) } : undefined,
    } })
  }

  messageIssue(input: { issue_id: string; body: string; reopen: boolean; expected_revision: number; request_id: string }): Promise<CloudIssue> {
    const path = input.reopen ? 'reopenings' : 'messages'
    return this.authed(`issues/${id(input.issue_id)}/${path}`, { key: id(input.request_id), input: {
      [input.reopen ? 'reason' : 'body']: input.body, expected_revision: input.expected_revision,
    } })
  }
}

export const licensing = new Licensing()

