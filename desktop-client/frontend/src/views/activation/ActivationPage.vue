<script setup lang="ts">
import { VideoCameraOutlined } from '@ant-design/icons-vue'
import { App } from 'ant-design-vue'
import { useRouter } from 'vue-router'
import { computed, onMounted, ref } from 'vue'
import { LicenseError, licenseRequest } from '../../api/licensing'
import { errorMessage } from '../../api/settings'
import { useLicenseStore } from '../../stores/license'
import { RouteName } from '../../router/names'
import { usePreviewStore } from '../../stores/preview'
import { isEE } from '../../utils/ipcRenderer'
import AppearancePicker from '../../components/AppearancePicker.vue'

const router = useRouter()
const preview = usePreviewStore()
const auth = useLicenseStore()
const licenseKey = ref('')
const device = ref('')
const busy = ref(false)
const failure = ref('')
const unreadable = ref(false)
const canReset = computed(() => unreadable.value || auth.verificationCode === 'CREDENTIAL_UNREADABLE')
const canActivate = computed(() => !!licenseKey.value.trim() && !busy.value)
const { modal, message } = App.useApp()

function showFailure(error: unknown): void {
  failure.value = errorMessage(error)
  unreadable.value = error instanceof LicenseError && error.code === 'CREDENTIAL_UNREADABLE'
}

async function loadDevice(): Promise<void> {
  if (!isEE) return
  try {
    device.value = await licenseRequest('controller/auth/deviceInfo')
  } catch (error) {
    showFailure(error)
  }
}

onMounted(loadDevice)

function resetCredentials(): void {
  modal.confirm({
    title: '重置本机凭证',
    content: '重置后需要重新输入卡密。如需处理旧设备绑定，请联系发卡方。',
    okText: '重置凭证',
    cancelText: '取消',
    okType: 'danger',
    async onOk() {
      busy.value = true
      try {
        await licenseRequest('controller/auth/resetUnreadableCredentials')
        unreadable.value = false
        failure.value = ''
        auth.accept(null)
        await loadDevice()
      } catch (error) {
        showFailure(error)
      } finally {
        busy.value = false
      }
    },
  })
}

async function activate(): Promise<void> {
  if (!canActivate.value) return
  busy.value = true
  failure.value = ''
  try {
    auth.accept(await licenseRequest('controller/auth/activate', { license_key: licenseKey.value.trim() }))
    licenseKey.value = ''
    await router.replace({ name: RouteName.home })
  } catch (error) {
    showFailure(error)
  } finally {
    busy.value = false
  }
}

async function restore(): Promise<void> {
  busy.value = true
  failure.value = ''
  try {
    await auth.verify()
    if (auth.authorization) await router.replace({ name: auth.active ? RouteName.home : RouteName.accountLicense })
    else if (!auth.verificationError) failure.value = '本机暂无可恢复的授权会话'
  } finally {
    busy.value = false
  }
}

async function copyDevice(): Promise<void> {
  try {
    await navigator.clipboard.writeText(device.value)
    message.success('已复制设备标识')
  } catch {
    message.error('复制失败，请手动选择设备标识并复制')
  }
}

function enterPreview(): void {
  preview.enter()
  void router.replace({ name: RouteName.home })
}
</script>

<template>
  <main class="activation-screen">
    <AppearancePicker class="activation-appearance" />
    <a-card class="activation-card panel-strip panel-signal">
      <a-space direction="vertical" size="large" class="w-full">
        <div>
          <VideoCameraOutlined />
          <a-typography-title :level="2" class="mt-3">激活工作台</a-typography-title>
          <a-typography-text type="secondary">输入发卡方提供的卡密，验证后绑定本机。</a-typography-text>
        </div>
        <template v-if="isEE">
          <a-alert v-if="failure || auth.verificationError" type="error" show-icon :message="failure || auth.verificationError" />
          <form class="activation-form" @submit.prevent="activate">
            <label for="activation-key">卡密</label>
            <a-input-password id="activation-key" v-model:value="licenseKey" placeholder="输入卡密"
              :maxlength="100" :disabled="busy" autocomplete="off" />
            <a-button type="primary" html-type="submit" block :loading="busy" :disabled="!canActivate">验证并激活</a-button>
          </form>
          <div v-if="device">
            <a-typography-text type="secondary">{{ device.startsWith('MB-') ? '设备码' : '设备公钥标识' }}</a-typography-text>
            <div><code>{{ device }}</code><a-button type="link" size="small" @click="copyDevice">复制</a-button></div>
          </div>
          <a-space wrap>
            <a-button :disabled="busy" @click="restore">恢复本机授权</a-button>
            <a-button v-if="canReset" danger :disabled="busy" @click="resetCredentials">重置本机凭证</a-button>
            <a-button :disabled="busy" @click="router.push({ name: RouteName.settingsPaths })">本机设置</a-button>
          </a-space>
        </template>
        <template v-else>
          <a-alert type="info" show-icon message="请在桌面版中完成卡密激活" />
          <a-button type="primary" block @click="enterPreview">进入原型预览</a-button>
        </template>
      </a-space>
    </a-card>
  </main>
</template>

<style scoped lang="scss">
.activation-form {
  display: grid;
  gap: 8px;

  :deep(.ant-btn) {
    margin-top: 12px;
  }
}

.activation-screen {
  display: grid;
  min-height: 100%;
  place-items: center;
  padding: 64px 24px 24px;
  background: var(--paper);

  /* 工位台面上方一道墨色压顶，暗示机身质感 */
  position: relative;

  &::before {
    content: '';
    position: absolute;
    inset: 0 0 auto 0;
    height: 6px;
    background: var(--chrome);
  }
}

.activation-appearance {
  position: absolute;
  inset: var(--sp-5) var(--sp-6) auto auto;
}

.activation-card {
  width: min(100%, 420px);
  background-image: var(--overview-background, none);

  :deep(.ant-card-body) {
    padding: 32px;
  }

  /* 品牌图标尺寸 */
  :deep(.anticon-video-camera) {
    font-size: 28px;
    color: var(--signal);
  }

  /* 标题紧凑、正文留白，突出「进入预览」主按钮 */
  :deep(.ant-typography-title) {
    font-weight: 700;
    letter-spacing: -0.02em;
  }
}
</style>
