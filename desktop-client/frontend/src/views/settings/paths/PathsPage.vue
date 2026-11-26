<script setup lang="ts">
import { App, Switch as ASwitch, Tooltip as ATooltip } from 'ant-design-vue'
import { FolderOpenOutlined } from '@ant-design/icons-vue'
import { computed, onMounted, reactive, ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { defaultPreferences, directoryLabels, transcodePresets, videoProcessingModes } from '../../../../../shared/settings'
import type { DirectoryField, Preferences } from '../../../../../shared/settings'
import { errorMessage, settingsRequest } from '../../../api/settings'
import { usePreferencesStore } from '../../../stores/preferences'

const directories = Object.keys(directoryLabels) as DirectoryField[]
const switches = [
  { key: 'deepProcessing', label: '深度处理', hint: '开启后转码前自动执行云端去字幕，按视频时长消耗 AI 额度。' },
  { key: 'aiIntro', label: 'AI 制作简介', hint: '制作任务默认勾选；转码完成后自动生成简介材料。' },
  { key: 'aiNotice', label: 'AI 制作提示', hint: '在成片中加入 AI 内容标识。' },
  { key: 'burnTitle', label: '烧录剧名', hint: '将当前剧名烧录到成片画面。' },
] as const
const materials = [
  { key: 'costImage', label: '成本图' },
  { key: 'processImage', label: '过程图' },
  { key: 'poster', label: '海报' },
] as const

const { message, modal } = App.useApp()
const store = usePreferencesStore()
const values = reactive<Preferences>({ ...defaultPreferences })
const revision = ref<number>()
const baseline = ref('')
const loading = ref(false)
const saving = ref(false)
const picking = ref<DirectoryField>()
const error = ref('')
const dirty = computed(() => revision.value !== undefined && JSON.stringify(values) !== baseline.value)
const blocked = computed(() => revision.value === undefined || loading.value || saving.value || Boolean(picking.value))

async function load(): Promise<void> {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const result = await store.load()
    Object.assign(values, result.values)
    baseline.value = JSON.stringify(values)
    revision.value = result.revision
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function pick(field: DirectoryField): Promise<void> {
  if (blocked.value) return
  picking.value = field
  try {
    const result = await settingsRequest('controller/fs/pickDirectory', { field, current: values[field] })
    if (result !== null) values[field] = result
  } catch (cause) {
    message.error(errorMessage(cause))
  } finally {
    picking.value = undefined
  }
}

async function save(): Promise<void> {
  if (blocked.value || !dirty.value || revision.value === undefined) return
  saving.value = true
  error.value = ''
  try {
    const result = await store.save({ ...values }, revision.value)
    Object.assign(values, result.values)
    baseline.value = JSON.stringify(values)
    revision.value = result.revision
    message.success('设置已保存')
  } catch (cause) {
    error.value = errorMessage(cause)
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
      title: '放弃未保存的设置？',
      okText: '放弃修改',
      cancelText: '继续编辑',
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    })
  })
})
</script>

<template>
  <a-form :model="values" layout="vertical" class="section-space" @finish="save">
    <a-alert v-if="error" type="error" show-icon :message="error">
      <template #action><a-button size="small" :disabled="saving" @click="load">重新读取</a-button></template>
    </a-alert>

    <a-card title="默认目录" class="workbench-panel" :loading="loading && revision === undefined">
      <div class="directory-settings">
        <a-form-item v-for="field in directories" :key="field" :label="directoryLabels[field]" :html-for="field">
          <a-input-group compact class="path-field">
            <a-input
              :id="field" v-model:value="values[field]"
              class="path-input" allow-clear :disabled="blocked" placeholder="未设置"
            />
            <a-button :loading="picking === field" :disabled="blocked" :aria-label="'浏览' + directoryLabels[field]" @click="pick(field)">
              <template #icon><FolderOpenOutlined /></template>
              浏览
            </a-button>
          </a-input-group>
        </a-form-item>
      </div>
    </a-card>

    <a-card title="本机转码默认值" class="workbench-panel">
      <div class="settings-fields">
        <a-form-item label="默认转码预设" html-for="preset">
          <a-select id="preset" v-model:value="values.preset" :options="[...transcodePresets]" :disabled="blocked" />
        </a-form-item>
        <a-form-item label="处理并发" html-for="concurrency" extra="同时处理的分集数，支持 1 至 16。">
          <a-input-number id="concurrency" v-model:value="values.concurrency" :min="1" :max="16" :disabled="blocked" />
        </a-form-item>
        <a-form-item label="视频解码" html-for="videoDecoding" extra="用于成片转码和草稿视频切片。">
          <a-select id="videoDecoding" v-model:value="values.videoDecoding" :options="[...videoProcessingModes]" :disabled="blocked" />
        </a-form-item>
        <a-form-item label="H.264 视频编码" html-for="videoEncoding" extra="用于成片和草稿视频片段。">
          <a-select id="videoEncoding" v-model:value="values.videoEncoding" :options="[...videoProcessingModes]" :disabled="blocked" />
        </a-form-item>
      </div>
    </a-card>

    <a-card title="转码参数" class="workbench-panel">
      <div class="setting-switches">
        <div class="setting-row">
          <div class="ultra-label">
            <label for="ultra">重炮手</label>
            <a-tag>开发中</a-tag>
          </div>
          <a-tooltip title="开发中，敬请期待" :trigger="['hover', 'focus']">
            <span class="disabled-switch" tabindex="0" aria-label="重炮手：开发中，敬请期待">
              <a-switch id="ultra" :checked="false" disabled aria-label="重炮手" />
            </span>
          </a-tooltip>
        </div>
        <div v-for="item in switches" :key="item.key" class="setting-row">
          <div>
            <label :for="item.key">{{ item.label }}</label>
            <span>{{ item.hint }}</span>
          </div>
          <a-switch :id="item.key" v-model:checked="values[item.key]" :aria-label="item.label" :disabled="blocked" />
        </div>
        <div class="setting-row">
          <div>
            <label for="episodeSeconds">单集最大时长（秒）</label>
            <span>支持 55 至 80 秒。</span>
          </div>
          <a-input-number id="episodeSeconds" v-model:value="values.episodeSeconds" :min="55" :max="80" :disabled="blocked" />
        </div>
      </div>

      <a-form-item label="默认制作材料" class="material-options" extra="转码完成后按勾选自动生成，产物保存在输出目录的「制作材料」中。">
        <a-space wrap size="middle">
          <a-checkbox v-for="item in materials" :key="item.key" v-model:checked="values[item.key]" :disabled="blocked">
            {{ item.label }}
          </a-checkbox>
        </a-space>
      </a-form-item>
    </a-card>

    <div class="settings-actions">
      <a-typography-text v-if="dirty" type="secondary" aria-live="polite">有未保存的修改</a-typography-text>
      <a-button type="primary" html-type="submit" :loading="saving" :disabled="blocked || !dirty">保存设置</a-button>
    </div>
  </a-form>
</template>

<style scoped lang="scss">
.settings-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
  column-gap: var(--sp-5);
}
.settings-fields :deep(.ant-form-item) {
  margin-bottom: var(--sp-3);
}
.directory-settings :deep(.ant-form-item) {
  margin-bottom: var(--sp-3);
}
.directory-settings :deep(.ant-form-item:last-child) {
  margin-bottom: 0;
}
.directory-settings :deep(.ant-form-item-row) {
  display: grid;
  grid-template-columns: 134px minmax(0, 1fr);
  align-items: center;
  column-gap: var(--sp-4);
}
.directory-settings :deep(.ant-form-item-label) {
  padding: 0;
  text-align: start;
}
.path-field {
  display: flex;
}
.path-input {
  flex: 1 1 auto;
  width: 0;
}
.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-4);
  border-top: 1px solid var(--line);
  padding-block: var(--sp-3);
}
.setting-row label {
  display: block;
  font-weight: 600;
}
.setting-row label + span:not(.ant-tag) {
  display: block;
  color: var(--ink-500);
  font-size: 13px;
}
.setting-row:first-child {
  border-top: 0;
  padding-top: 0;
}
.ultra-label {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
}
.disabled-switch {
  display: inline-flex;
  cursor: not-allowed;
}
.disabled-switch :deep(button) {
  pointer-events: none;
}
.material-options {
  border-top: 1px solid var(--line);
  padding-top: var(--sp-4);
  margin-bottom: 0;
}
.settings-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--sp-4);
}
</style>
