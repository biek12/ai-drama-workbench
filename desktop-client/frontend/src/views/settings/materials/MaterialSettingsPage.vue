<script setup lang="ts">
import { App, Modal as AModal } from 'ant-design-vue'
import { computed, onMounted, ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { imageEdgeLimit, imageLimit } from '../../../../../shared/settings'
import type { ImageSlot, ReportProfile, SettingsOperations } from '../../../../../shared/settings'
import { errorMessage, settingsRequest } from '../../../api/settings'
import ReportImageField from './ReportImageField.vue'
import SignaturePad from './SignaturePad.vue'
import { generateReportSeal } from './reportSeal'
import type { ReportSeal } from './reportSeal'

type ProfileUpdate = Omit<SettingsOperations['controller/settings/updateReportProfile'][0], 'expectedRevision'>
const { message, modal } = App.useApp()
const profile = ref<ReportProfile>()
const subject = ref('')
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const signing = ref(false)
const sealPreview = ref<ReportSeal>()
const dirty = computed(() => profile.value && subject.value.trim() !== profile.value.subject)
const blocked = computed(() => !profile.value || loading.value || saving.value)

async function load(): Promise<void> {
  if (loading.value || saving.value) return
  loading.value = true
  error.value = ''
  try {
    profile.value = await settingsRequest('controller/settings/getReportProfile')
    subject.value = profile.value.subject
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function persist(update: ProfileUpdate): Promise<void> {
  const previous = profile.value
  if (!previous) throw new Error('请先读取成本报表资料')
  profile.value = await settingsRequest('controller/settings/updateReportProfile', {
    expectedRevision: previous.revision, ...update,
  })
}

async function saveSubject(): Promise<void> {
  if (blocked.value || !dirty.value) return
  saving.value = true
  error.value = ''
  try {
    await persist({ subject: subject.value })
    subject.value = profile.value?.subject ?? ''
    message.success('制作主体已保存')
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    saving.value = false
  }
}

async function normalizeImage(file: File): Promise<Uint8Array> {
  if (!file.size || file.size > imageLimit) throw new Error('请选择 5 MB 以内的图片')
  const header = new DataView(await file.slice(0, 12).arrayBuffer())
  const png = header.byteLength >= 8 && header.getBigUint64(0) === 0x89504e470d0a1a0an
  const jpeg = header.byteLength >= 3 && header.getUint16(0) === 0xffd8 && header.getUint8(2) === 0xff
  const webp = header.byteLength === 12 && header.getUint32(0) === 0x52494646 && header.getUint32(8) === 0x57454250
  if (!png && !jpeg && !webp) throw new Error('请选择 PNG、JPEG 或 WebP 图片')
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error('图片无法读取，请重新选择') })
  const canvas = document.createElement('canvas')
  try {
    const scale = Math.min(1, imageEdgeLimit / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('图片处理失败')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error('图片处理失败')), 'image/png')
    })
    return new Uint8Array(await blob.arrayBuffer())
  } finally {
    bitmap.close()
  }
}

async function saveImage(slot: ImageSlot, source: File | Uint8Array | null): Promise<void> {
  if (blocked.value) return
  saving.value = true
  error.value = ''
  try {
    const png = source instanceof File ? await normalizeImage(source) : source
    await persist({ image: { slot, png } })
    const label = slot === 'seal' ? '印章' : '签名'
    if (source instanceof Uint8Array) signing.value = false
    message.success(png ? `${label}已保存` : `${label}已移除`)
  } catch (cause) {
    error.value = errorMessage(cause)
    if (signing.value) message.error(error.value)
  } finally {
    saving.value = false
  }
}

function previewSeal(): void {
  if (blocked.value) return
  error.value = ''
  try {
    sealPreview.value = generateReportSeal(subject.value)
  } catch (cause) {
    error.value = errorMessage(cause)
  }
}

async function saveGeneratedSeal(): Promise<void> {
  const generated = sealPreview.value
  if (!generated || blocked.value) return
  saving.value = true
  error.value = ''
  try {
    await persist({ subject: generated.subject, image: { slot: 'seal', png: generated.png } })
    subject.value = generated.subject
    sealPreview.value = undefined
    message.success('印章已生成并保存')
  } catch (cause) {
    error.value = errorMessage(cause)
    message.error(error.value)
  } finally {
    saving.value = false
  }
}

onMounted(load)
onBeforeRouteLeave(() => {
  if (saving.value) return false
  if (!dirty.value) return true
  return new Promise<boolean>((resolve) => {
    modal.confirm({
      title: '放弃未保存的制作主体？',
      okText: '放弃修改',
      cancelText: '继续编辑',
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    })
  })
})
</script>

<template>
  <div class="section-space">
    <a-alert v-if="error" type="error" show-icon :message="error">
      <template #action><a-button size="small" :disabled="saving" @click="load">重新读取</a-button></template>
    </a-alert>

    <a-card title="成本报表资料" class="workbench-panel" :loading="loading && !profile">
      <a-form :model="{ subject }" layout="vertical" @finish="saveSubject">
        <a-form-item label="制作主体" html-for="subject" extra="填写用于成本报表的公司或制作主体名称，2 至 30 字。">
          <a-input-group compact class="subject-field">
            <a-input id="subject" v-model:value="subject" class="subject-input" allow-clear :maxlength="60" :disabled="blocked" />
            <a-button type="primary" html-type="submit" :disabled="blocked || !dirty">保存主体</a-button>
          </a-input-group>
        </a-form-item>
      </a-form>
      <ReportImageField
        label="印章" hint="可根据制作主体生成圆形印章，也可上传自备印章（最大 5 MB）。"
        :source="profile?.seal ?? null" :disabled="blocked"
        @select="saveImage('seal', $event)" @remove="saveImage('seal', null)"
      >
        <a-button :disabled="blocked" @click="previewSeal">生成印章</a-button>
      </ReportImageField>
      <ReportImageField
        label="签名" hint="可手写签名，或上传 PNG、JPEG、WebP，最大 5 MB。"
        :source="profile?.signature ?? null" :disabled="blocked"
        @select="saveImage('signature', $event)" @remove="saveImage('signature', null)"
      >
        <a-button :disabled="blocked" @click="signing = true">手写签名</a-button>
      </ReportImageField>
    </a-card>
    <SignaturePad
      v-if="signing" :saving="saving" @cancel="signing = false"
      @save="saveImage('signature', $event)" @failure="message.error('签名图片生成失败，请重试')"
    />
    <a-modal
      :open="Boolean(sealPreview)" title="生成印章" ok-text="确认保存" cancel-text="取消"
      :mask-closable="false" :closable="!saving" :keyboard="!saving"
      :confirm-loading="saving" :cancel-button-props="{ disabled: saving }"
      @ok="saveGeneratedSeal" @cancel="sealPreview = undefined"
    >
      <p>将为「{{ sealPreview?.subject }}」保存以下印章。</p>
      <p v-if="profile?.seal">确认后会替换已保存的印章。</p>
      <img v-if="sealPreview" :src="sealPreview.preview" alt="生成的印章预览" class="seal-preview" />
    </a-modal>
  </div>
</template>

<style scoped lang="scss">
.subject-field {
  display: flex;
  max-width: 520px;
}
.subject-input {
  flex: 1 1 auto;
  width: 0;
}
.seal-preview {
  display: block;
  width: min(100%, 360px);
  margin: var(--sp-4) auto;
}
</style>
