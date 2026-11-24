<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { App } from 'ant-design-vue'
import type { Eligibility, LicenseDevice, UnbindRequest } from '../../../../../shared/licensing'
import { displayDate, licenseRequest, licenseStateLabels } from '../../../api/licensing'
import { errorMessage } from '../../../api/settings'
import { useLicenseStore } from '../../../stores/license'
import { usePreviewStore } from '../../../stores/preview'

const auth = useLicenseStore()
const { message } = App.useApp()
const preview = usePreviewStore()
const license = computed(() => auth.authorization?.license)
const device = computed(() => auth.authorization?.device)
const devices = ref<LicenseDevice[]>([])
const requests = ref<UnbindRequest[]>([])
const loading = ref(false)
const failure = ref('')
const switchOpen = ref(false)
const nextKey = ref('')
const unbindDevice = ref<LicenseDevice>()
const eligibility = ref<Eligibility>()
const reason = ref('')
const actionError = ref('')
const submitting = ref(false)
let requestId = ''
let lastReason = ''
let generation = 0

const requestLabels = { pending: '待审核', approved: '已通过', rejected: '已拒绝', closed: '已关闭' }

async function load(): Promise<void> {
  if (preview.active || !license.value) return
  const current = ++generation
  loading.value = true
  failure.value = ''
  try {
    const result = await Promise.all([
      licenseRequest('controller/auth/devices'),
      licenseRequest('controller/auth/unbindRequests'),
    ])
    if (current === generation) [devices.value, requests.value] = result
  } catch (error) {
    if (current === generation) failure.value = errorMessage(error)
  } finally {
    if (current === generation) loading.value = false
  }
}

async function refresh(): Promise<void> {
  await auth.verify()
  await load()
}

async function copyDevice(): Promise<void> {
  if (!device.value) return
  try {
    await navigator.clipboard.writeText(device.value.device_code || device.value.device_key_id)
    message.success('已复制设备标识')
  } catch {
    message.error('复制失败，请手动选择设备标识并复制')
  }
}

function openSwitch(): void {
  nextKey.value = ''
  actionError.value = ''
  switchOpen.value = true
}

async function switchLicense(): Promise<void> {
  if (!nextKey.value.trim() || submitting.value) return
  submitting.value = true
  actionError.value = ''
  try {
    auth.accept(await licenseRequest('controller/auth/switchLicense', { new_license_key: nextKey.value }))
    nextKey.value = ''
    switchOpen.value = false
    message.success('已切换授权')
  } catch (error) {
    actionError.value = errorMessage(error)
  } finally {
    submitting.value = false
  }
}

async function checkUnbind(row: LicenseDevice): Promise<void> {
  actionError.value = ''
  reason.value = ''
  lastReason = ''
  requestId = crypto.randomUUID()
  eligibility.value = undefined
  unbindDevice.value = row
  try {
    const result = await licenseRequest('controller/auth/unbindEligibility', { device_id: row.device_id })
    if (unbindDevice.value?.device_id === row.device_id) eligibility.value = result
  } catch (error) {
    if (unbindDevice.value?.device_id === row.device_id) actionError.value = errorMessage(error)
  }
}

async function requestUnbind(): Promise<void> {
  if (!unbindDevice.value || !eligibility.value?.allowed || !reason.value.trim() || submitting.value) return
  const normalized = reason.value.trim()
  if (lastReason && lastReason !== normalized) requestId = crypto.randomUUID()
  lastReason = normalized
  submitting.value = true
  actionError.value = ''
  try {
    await licenseRequest('controller/auth/requestUnbind', {
      device_id: unbindDevice.value.device_id, expected_revision: eligibility.value.revision, reason: normalized, request_id: requestId,
    })
    unbindDevice.value = undefined
    message.success('解绑申请已提交')
    await load()
  } catch (error) {
    actionError.value = errorMessage(error)
  } finally {
    submitting.value = false
  }
}

onMounted(load)
watch(() => license.value?.license_id, () => {
  generation++
  devices.value = []
  requests.value = []
  void load()
})
</script>

<template>
  <a-card v-if="preview.active" title="授权与设备" class="workbench-panel">
    <a-tag color="processing">预览会话</a-tag>
  </a-card>
  <div v-else-if="license && device" class="section-space">
    <a-card title="当前授权" class="workbench-panel">
      <a-alert v-if="auth.verificationError" class="mb-4" type="warning" show-icon :message="auth.verificationError" />
      <a-descriptions bordered size="small" :column="1">
        <a-descriptions-item label="授权状态">
          <a-tag :color="license.state === 'active' ? 'success' : 'warning'">{{ licenseStateLabels[license.state] }}</a-tag>
        </a-descriptions-item>
        <a-descriptions-item label="卡密">{{ license.masked_license }}</a-descriptions-item>
        <a-descriptions-item label="套餐版本">{{ license.plan_version }}</a-descriptions-item>
        <a-descriptions-item label="到期时间">{{ displayDate(license.valid_until) }}</a-descriptions-item>
        <a-descriptions-item :label="device.device_code ? '设备码' : '设备公钥标识'">
          <a-space><code>{{ device.device_code || device.device_key_id }}</code><a-button type="link" size="small" @click="copyDevice">复制</a-button></a-space>
        </a-descriptions-item>
        <a-descriptions-item label="最近验证">{{ displayDate(device.last_verified_at) }}</a-descriptions-item>
        <a-descriptions-item label="设备名额">{{ devices.filter((row) => row.state === 'bound').length }} / {{ license.device_limit }}</a-descriptions-item>
      </a-descriptions>
      <a-space class="mt-4" wrap>
        <a-button :loading="loading" @click="refresh">验证授权</a-button>
        <a-button @click="openSwitch">更换卡密</a-button>
      </a-space>
    </a-card>
    <a-alert v-if="failure" type="error" show-icon :message="failure" />
    <a-card title="设备绑定" class="workbench-panel" :loading="loading && !devices.length">
      <a-list :data-source="devices" :locale="{ emptyText: failure ? '读取失败' : '暂无设备记录' }">
        <template #renderItem="{ item }">
          <a-list-item>
            <a-list-item-meta :description="item.device_code || item.device_key_id">
              <template #title>
                <a-space>
                  {{ item.device_summary }} <a-tag v-if="item.is_current">本机</a-tag>
                  <a-tag :color="item.state === 'bound' ? 'success' : 'default'">{{ item.state === 'bound' ? '已绑定' : '已解绑' }}</a-tag>
                </a-space>
              </template>
            </a-list-item-meta>
            <a-button v-if="item.state === 'bound' && license.allowed_actions.includes('request_unbind')" @click="checkUnbind(item)">
              申请解绑
            </a-button>
          </a-list-item>
        </template>
      </a-list>
    </a-card>
    <a-card title="解绑申请" class="workbench-panel" :loading="loading && !requests.length">
      <a-list :data-source="requests" :locale="{ emptyText: failure ? '读取失败' : '暂无解绑申请' }">
        <template #renderItem="{ item }">
          <a-list-item>
            <a-list-item-meta :title="item.reason" :description="item.outcome || displayDate(item.created_at)" />
            <a-tag :color="item.state === 'pending' ? 'processing' : item.state === 'approved' ? 'success' : 'default'">
              {{ requestLabels[(item as UnbindRequest).state] }}
            </a-tag>
          </a-list-item>
        </template>
      </a-list>
    </a-card>
  </div>
  <a-result v-else status="warning" title="当前没有可用的授权会话" />

  <a-modal :open="switchOpen" title="更换卡密" ok-text="验证并切换" cancel-text="取消" :confirm-loading="submitting"
    :ok-button-props="{ disabled: !nextKey.trim() }" @ok="switchLicense" @cancel="!submitting && (switchOpen = false)">
    <p>切换成功后，当前工作台使用新卡密，原授权下的任务和额度仍归原卡密。</p>
    <a-alert v-if="actionError" class="mb-3" type="error" show-icon :message="actionError" />
    <a-input-password v-model:value="nextKey" aria-label="新卡密" placeholder="输入新卡密" :maxlength="100" autocomplete="off" @press-enter="switchLicense" />
  </a-modal>

  <a-modal :open="!!unbindDevice" title="申请设备解绑" ok-text="提交申请" cancel-text="取消" :confirm-loading="submitting"
    :ok-button-props="{ disabled: !eligibility?.allowed || !reason.trim() }" @ok="requestUnbind" @cancel="!submitting && (unbindDevice = undefined)">
    <a-alert v-if="actionError" class="mb-3" type="error" show-icon :message="actionError" />
    <a-spin :spinning="!eligibility && !actionError">
      <p>{{ unbindDevice?.device_summary }} · {{ unbindDevice?.device_code || unbindDevice?.device_key_id }}</p>
      <template v-if="eligibility">
        <p>{{ eligibility.rule_summary }}。{{ eligibility.effect_summary }}</p>
        <a-alert v-if="!eligibility.allowed" type="warning" show-icon :message="eligibility.blocked_reason" />
        <a-textarea v-else v-model:value="reason" aria-label="解绑原因" placeholder="填写解绑原因" :maxlength="500" :rows="3" />
      </template>
    </a-spin>
  </a-modal>
</template>

