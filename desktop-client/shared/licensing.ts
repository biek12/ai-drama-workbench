export type LicenseState = 'active' | 'expired' | 'frozen' | 'unused' | 'activation_expired' | 'revoked'
export type QuotaUnit = 'cny_micros'

export interface License {
  license_id: string
  masked_license: string
  plan_version: string
  state: LicenseState
  activated_at: string | null
  valid_until: string | null
  device_limit: number
  allowed_actions: string[]
}

export interface LicenseDevice {
  device_id: string
  device_key_id: string
  device_code?: string
  device_summary: string
  last_verified_at: string
  bound_at: string
  unbound_at: string | null
  state: 'bound' | 'unbound'
  revision: number
  is_current: boolean
}

export interface DeviceProfile {
  device_code: string
  code_source: 'board_serial' | 'system_uuid' | 'board_model'
  board_manufacturer: string
  board_model: string
  board_version: string
  system: {
    cpu_model: string
    logical_processors: number
    memory_bytes: number
    gpu_models: string[]
    gpu_hardware_only: boolean
    os_version: string
    os_summary: string
    architecture: string
  }
}

export interface Authorization {
  license: License
  device: LicenseDevice
}

export interface Wallet {
  wallet_id: string
  unit: QuotaUnit
  available: number
  reserved: number
  consumed_net: number
  updated_at: string
  grants?: { grant_id: string; kind: string; available: number; reserved: number; expires_at: string }[]
}

export interface LedgerEntry {
  entry_id: string
  unit: QuotaUnit
  kind: string
  available_delta: number
  reserved_delta: number
  consumed_delta: number
  source_id: string
  plan_version: string
  created_at: string
}

export interface UnbindRequest {
  unbind_request_id: string
  device_id: string
  reason: string
  outcome: string
  state: 'pending' | 'approved' | 'rejected' | 'closed'
  created_at: string
}

export interface Eligibility {
  allowed: boolean
  blocked_reason: string
  rule_summary: string
  effect_summary: string
  revision: number
}

export interface LedgerPage {
  list: LedgerEntry[]
  has_next: boolean
  cursor: string | null
}

export interface ServiceNotice {
  notice_id: string
  title: string
  summary: string
  body: string
  body_html?: string
  published_at: string
}

export interface RedemptionResult {
  redemption_id: string
  state: 'redeemed'
  credit_entries: LedgerEntry[]
  balances: Wallet[]
}

export interface CloudPage<T> {
  items: T[]
  total: number
}

export interface CloudIssue {
  issue_id: string
  task_id?: string
  description: string
  state: 'new' | 'in_progress' | 'waiting_customer' | 'waiting_admin' | 'closed'
  revision: number
  updated_at: string
}

export interface CloudIssueDetails extends CloudIssue {
  messages: { message_id: string; author: 'desktop' | 'support'; body: string; created_at: string }[]
}

export interface LicenseOperations {
  'controller/auth/deviceInfo': [undefined, string]
  'controller/auth/status': [undefined, Authorization | null]
  'controller/auth/recover': [undefined, Authorization | null]
  'controller/auth/activate': [{ license_key: string }, Authorization]
  'controller/auth/switchLicense': [{ new_license_key: string }, Authorization]
  'controller/auth/logout': [undefined, null]
  'controller/auth/resetUnreadableCredentials': [undefined, null]
  'controller/auth/devices': [undefined, LicenseDevice[]]
  'controller/auth/unbindEligibility': [{ device_id: string }, Eligibility]
  'controller/auth/requestUnbind': [
    { device_id: string; reason: string; expected_revision: number; request_id: string },
    UnbindRequest,
  ]
  'controller/auth/unbindRequests': [undefined, UnbindRequest[]]
  'controller/quota/wallets': [undefined, Wallet[]]
  'controller/quota/ledger': [{ cursor?: string; unit?: QuotaUnit }, LedgerPage]
  'controller/quota/entry': [{ entry_id: string }, LedgerEntry]
  'controller/quota/redeem': [{ redemption_code: string; request_id: string }, RedemptionResult]
  'controller/app/notices': [undefined, ServiceNotice[]]
  'controller/app/notice': [{ notice_id: string }, ServiceNotice]
  'controller/issues/list': [{ page: number }, CloudPage<CloudIssue>]
  'controller/issues/get': [{ issue_id: string }, CloudIssueDetails]
  'controller/issues/create': [{ description: string; task_id?: string; request_id: string }, CloudIssue]
  'controller/issues/message': [{ issue_id: string; body: string; reopen: boolean; expected_revision: number; request_id: string }, CloudIssue]
}

