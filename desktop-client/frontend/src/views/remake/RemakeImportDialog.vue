<script setup lang="ts">
import { FolderOpenOutlined, ThunderboltOutlined, VideoCameraOutlined } from '@ant-design/icons-vue'
import { onBeforeUnmount, ref, watch } from 'vue'
import type { LibraryDrama, RemakeImportMode, RemakeImportSelection } from '../../../../shared/production'
import { materialRequest } from '../../api/materials'
import { mediaRequest } from '../../api/media'
import { errorMessage } from '../../api/settings'
import { formatMediaSize } from '../../stores/production'

const emit = defineEmits<{ close: []; imported: [LibraryDrama] }>()
const selection = ref<RemakeImportSelection>()
const picking = ref<RemakeImportMode>()
const originalTitle = ref('')
const naming = ref<'original' | 'ai'>('original')
const generated = ref<string[]>([])
const outputTitle = ref('')
const generating = ref(false)
const importing = ref(false)
const sourceError = ref('')
const titleError = ref('')
let disposed = false

function clearSelection() {
  const id = selection.value?.id
  selection.value = undefined
  if (id) void mediaRequest('controller/media/discardRemakeImport', { id }).catch(() => undefined)
}

onBeforeUnmount(() => {
  disposed = true
  if (!importing.value) clearSelection()
})

watch(originalTitle, () => {
  generated.value = []
  outputTitle.value = ''
  titleError.value = ''
})

async function pick(mode: RemakeImportMode) {
  if (picking.value) return
  sourceError.value = ''
  picking.value = mode
  try {
    const next = await mediaRequest('controller/media/pickRemakeImport', { mode })
    if (!next) return
    if (disposed) {
      void mediaRequest('controller/media/discardRemakeImport', { id: next.id }).catch(() => undefined)
      return
    }
    selection.value = next
    originalTitle.value = next.originalTitle
    naming.value = 'original'
  } catch (cause) {
    sourceError.value = errorMessage(cause)
  } finally {
    picking.value = undefined
  }
}

function chooseAgain() {
  clearSelection()
  generating.value = false
  originalTitle.value = ''
  generated.value = []
  outputTitle.value = ''
  sourceError.value = ''
}

async function generate() {
  const id = selection.value?.id
  const title = originalTitle.value.trim()
  if (!id || !title || generating.value || importing.value) return
  const current = () => !disposed && selection.value?.id === id
  generating.value = true
  titleError.value = ''
  try {
    let run = await materialRequest('controller/materials/startRemakeTitle', { id, originalTitle: title })
    const deadline = Date.now() + 180_000
    while (current() && Date.now() < deadline && run.state === 'working' && !run.message?.includes('待核实')) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 3000))
      if (!current()) return
      run = await materialRequest('controller/materials/check', { id: run.id })
    }
    if (!current()) return
    if (run.state === 'done' && run.titles?.length) {
      generated.value = run.titles
      outputTitle.value = ''
    } else {
      titleError.value = run.state === 'working' && !run.message?.includes('待核实')
        ? '候选仍在生成，可稍后再次获取。'
        : run.message ?? 'AI 剧名生成失败，可重试或使用原剧名。'
    }
  } catch (cause) {
    if (current()) titleError.value = errorMessage(cause)
  } finally {
    if (current()) generating.value = false
  }
}

async function confirmImport() {
  if (!selection.value || !originalTitle.value.trim() || importing.value || (naming.value === 'ai' && !outputTitle.value)) return
  const id = selection.value.id
  sourceError.value = ''
  importing.value = true
  try {
    const drama = await mediaRequest('controller/media/importRemakeFiles', {
      id, originalTitle: originalTitle.value, outputTitle: naming.value === 'ai' ? outputTitle.value : '',
    })
    if (!disposed) emit('imported', drama)
  } catch (cause) {
    if (!disposed) sourceError.value = errorMessage(cause)
  } finally {
    importing.value = false
    if (disposed) void mediaRequest('controller/media/discardRemakeImport', { id }).catch(() => undefined)
  }
}
</script>

<template>
  <a-modal open title="导入剧目" :width="560" :closable="!picking && !importing"
    :keyboard="!picking && !importing" :mask-closable="false" @cancel="emit('close')">
    <a-alert v-if="sourceError" class="import-error" type="error" show-icon :message="sourceError" />
    <div v-if="!selection" class="import-sources">
      <a-button block :loading="picking === 'directory'" :disabled="!!picking" @click="pick('directory')">
        <template #icon><FolderOpenOutlined /></template>
        <span><strong>选择剧目目录</strong><small>读取文件夹中的原片分集</small></span>
      </a-button>
      <a-button block :loading="picking === 'files'" :disabled="!!picking" @click="pick('files')">
        <template #icon><VideoCameraOutlined /></template>
        <span><strong>选择视频文件</strong><small>可一次选择多个视频</small></span>
      </a-button>
    </div>
    <template v-else>
      <div class="import-summary">
        <div class="import-summary-icon"><FolderOpenOutlined v-if="selection.mode === 'directory'" /><VideoCameraOutlined v-else /></div>
        <div class="import-summary-body">
          <strong>{{ selection.episodeCount }} 集 · {{ formatMediaSize(selection.totalBytes) }}</strong>
          <small :title="selection.firstEpisode">{{ selection.firstEpisode }}</small>
        </div>
        <a-button type="link" size="small" :disabled="importing" @click="chooseAgain">重新选择</a-button>
      </div>

      <a-form layout="vertical" class="import-form">
        <a-form-item label="识别的原剧名" required>
          <a-input v-model:value="originalTitle" aria-label="识别的原剧名" :disabled="generating || importing" :maxlength="80"
            placeholder="请输入原剧名" />
        </a-form-item>
        <a-form-item label="导入后使用的剧名">
          <a-radio-group v-model:value="naming" :disabled="importing">
            <a-radio value="original">使用原剧名</a-radio>
            <a-radio value="ai">AI 生成新剧名</a-radio>
          </a-radio-group>
        </a-form-item>
        <div v-if="naming === 'ai'" class="import-ai">
          <a-radio-group v-if="generated.length" v-model:value="outputTitle" aria-label="剧名候选" class="import-choices" :disabled="importing">
            <a-radio v-for="title in generated" :key="title" :value="title">{{ title }}</a-radio>
          </a-radio-group>
          <template v-else>
            <a-button :loading="generating" :disabled="!originalTitle.trim() || importing" @click="generate">
              <template #icon><ThunderboltOutlined /></template>
              生成候选
            </a-button>
            <small>根据原剧名生成候选，使用 AI 额度。</small>
          </template>
          <a-alert v-if="titleError" type="warning" show-icon :message="titleError" />
        </div>
      </a-form>
    </template>
    <template #footer>
      <a-button :disabled="!!picking || importing" @click="emit('close')">取消</a-button>
      <a-button v-if="selection" type="primary" :loading="importing"
        :disabled="!originalTitle.trim() || (naming === 'ai' && !outputTitle)" @click="confirmImport">确认导入</a-button>
    </template>
  </a-modal>
</template>

<style scoped lang="scss">
.import-sources {
  display: grid;
  gap: var(--sp-2);
}
.import-sources :deep(.ant-btn) {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  height: auto;
  min-height: 66px;
  padding: var(--sp-2) var(--sp-3);
  border-radius: var(--radius-sm);
  text-align: start;
}
.import-sources :deep(.ant-btn > .anticon), .import-summary-icon {
  color: var(--signal);
  font-size: 18px;
}
.import-sources strong, small {
  display: block;
}
small {
  color: var(--ink-500);
  font-size: 12px;
  line-height: 1.55;
}
.import-error {
  margin-block-end: var(--sp-3);
}
.import-summary {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  padding: var(--sp-2) var(--sp-3);
  margin-block-end: var(--sp-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-alt);
}
.import-summary-body {
  flex: 1;
  min-width: 0;
}
.import-summary-body small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.import-form :deep(.ant-form-item) {
  margin-block-end: var(--sp-3);
}
.import-ai {
  display: grid;
  justify-items: start;
  gap: var(--sp-2);
}
.import-choices {
  display: grid;
  gap: var(--sp-2);
  overflow-wrap: anywhere;
}
</style>
