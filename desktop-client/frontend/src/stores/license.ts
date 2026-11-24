import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { Authorization } from '../../../shared/licensing'
import { LicenseError, licenseRequest } from '../api/licensing'
import { errorMessage } from '../api/settings'
import { isEE } from '../utils/ipcRenderer'

export const useLicenseStore = defineStore('license', () => {
  const authorization = ref<Authorization | null>(null)
  const initialized = ref(false)
  const verificationError = ref('')
  const verificationCode = ref<string>()
  const active = computed(() => !!authorization.value &&
    authorization.value.license.state === 'active' && !verificationError.value)
  let checking: Promise<void> | undefined
  let generation = 0

  function accept(value: Authorization | null): void {
    generation++
    authorization.value = value
    verificationError.value = ''
    verificationCode.value = undefined
  }

  function verify(): Promise<void> {
    if (!isEE) return Promise.resolve()
    if (checking) return checking
    const current = generation
    checking = licenseRequest('controller/auth/status').then((value) => {
      if (generation === current) accept(value)
    }).catch((error: unknown) => {
      if (generation !== current) return
      if (error instanceof LicenseError && ['SESSION_EXPIRED', 'DEVICE_UNBOUND', 'LICENSE_REVOKED'].includes(error.code ?? '')) {
        authorization.value = null
      }
      verificationError.value = errorMessage(error)
      verificationCode.value = error instanceof LicenseError ? error.code : undefined
    }).finally(() => {
      initialized.value = true
      checking = undefined
    })
    return checking
  }

  return { authorization, initialized, active, verificationError, verificationCode, accept, verify }
})

