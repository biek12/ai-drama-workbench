<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { NovelAttribution } from '../../../../../shared/materials'
import { materialRequest } from '../../../api/materials'
import { errorMessage } from '../../../api/settings'

const props = defineProps<{ dramaId: string; novel?: NovelAttribution }>()
const emit = defineEmits<{ close: []; saved: [novel?: NovelAttribution] }>()
const draft = ref<NovelAttribution>({ title: '', ...props.novel })
const matches = ref<NovelAttribution[]>([])
const clues = ref('')
const scanned = ref(false)
const analyzing = ref(false)
const saving = ref(false)
const error = ref('')

async function analyze() {
  analyzing.value = true
  error.value = ''
  try {
    matches.value = await materialRequest('controller/materials/analyzeNovel', { dramaId: props.dramaId })
    scanned.value = true
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    analyzing.value = false
  }
}

async function search() {
  try {
    await materialRequest('controller/materials/searchNovel', { dramaId: props.dramaId, clues: clues.value })
  } catch (cause) {
    error.value = errorMessage(cause)
  }
}

function fill(candidate: NovelAttribution) {
  draft.value = { ...candidate, notes: draft.value.title === candidate.title ? draft.value.notes : undefined }
}

async function save(novel: NovelAttribution | null) {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    await materialRequest('controller/materials/saveNovel', { dramaId: props.dramaId, novel: novel && { ...novel } })
    emit('saved', novel ?? undefined)
    emit('close')
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    saving.value = false
  }
}

onMounted(() => { if (!props.novel) void analyze() })
</script>

<template>
  <a-modal title="原小说资料" :open="true" :width="620" :mask-closable="!saving" :closable="!saving"
    :keyboard="!saving" @cancel="emit('close')">
    <div class="novel-fields">
      <a-space wrap>
        <a-button :loading="analyzing" @click="analyze">分析本机素材</a-button>
      </a-space>
      <div class="novel-search">
        <a-input v-model:value="clues" aria-label="原著搜索线索" placeholder="可添加人物名或关键情节缩小搜索范围" :maxlength="120" @press-enter="search" />
        <a-button type="link" @click="search">搜索原著线索</a-button>
      </div>
      <a-alert v-if="error" type="error" show-icon :message="error" />
      <div v-for="candidate in matches" :key="candidate.title" class="novel-match">
        <div><strong>《{{ candidate.title }}》{{ candidate.author ? ' · ' + candidate.author : '' }}</strong><p>{{ candidate.evidence }}</p></div>
        <a-button size="small" @click="fill(candidate)">填入核对</a-button>
      </div>
      <p v-if="scanned && !matches.length" class="novel-hint">在本机简介、署名资料和可读取的字幕中未找到明确线索。可搜索后填写核实的书名。</p>
      <a-form layout="vertical">
        <a-form-item label="书名" required><a-input v-model:value="draft.title" aria-label="原小说书名" :maxlength="120" /></a-form-item>
        <a-form-item label="作者"><a-input v-model:value="draft.author" aria-label="原小说作者" :maxlength="120" /></a-form-item>
        <a-form-item label="来源或依据"><a-input v-model:value="draft.evidence" aria-label="原小说来源或依据" :maxlength="500" /></a-form-item>
        <a-form-item label="剧情参考"><a-textarea v-model:value="draft.notes" aria-label="原著剧情参考" :rows="3" :maxlength="4000"
          placeholder="可填写已核对、与短剧剧情相关的梗概" /></a-form-item>
      </a-form>
      <p class="novel-hint">确认后的原著书名和剧情参考会用于生成剧名和简介。</p>
    </div>
    <template #footer>
      <a-button v-if="novel" :disabled="saving" @click="save(null)">清除原著资料</a-button>
      <a-button :disabled="saving" @click="emit('close')">关闭</a-button>
      <a-button type="primary" :disabled="!draft.title.trim()" :loading="saving" @click="save(draft)">确认并保存</a-button>
    </template>
  </a-modal>
</template>

<style scoped>
.novel-fields { display: grid; gap: var(--sp-3); max-height: 64dvh; overflow: auto; padding: 2px; }
.novel-fields :deep(.ant-form-item) { margin-bottom: var(--sp-3); }
.novel-fields :deep(.ant-form-item:last-child) { margin-bottom: 0; }
.novel-match { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); padding: var(--sp-3); background: var(--surface-alt); border-radius: var(--radius-md); }
.novel-search { display: flex; align-items: center; gap: var(--sp-2); }
.novel-match p, .novel-hint { margin: 0; color: var(--ink-500); overflow-wrap: anywhere; }
</style>
