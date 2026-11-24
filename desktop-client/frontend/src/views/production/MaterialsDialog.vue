<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import {
  imageEffectTemplates, materialLabels, type ImageEffectTemplate, type MaterialContext, type MaterialKind, type MaterialRequest,
  type MaterialRun, type PosterMode,
} from '../../../../shared/materials'
import { materialRequest } from '../../api/materials'
import { formatAIBalance } from '../../api/licensing'
import { errorMessage } from '../../api/settings'
import { ipcMode } from '../../utils/ipcRenderer'
import { useProductionStore } from '../../stores/production'

const props = defineProps<{ dramas: { id: string; name: string }[]; initialKind?: MaterialKind | 'title' }>()
const emit = defineEmits<{ close: []; titleSelected: [title: string] }>()
const production = useProductionStore()

interface Row {
  id: string
  name: string
  context?: MaterialContext
  outputId?: string
  runs: MaterialRun[]
  busy: boolean
  error: string
}

const kind = ref<MaterialKind | 'title'>(props.initialKind ?? 'cost')
const kindLabel = computed(() => kind.value === 'title' ? '剧名' : materialLabels[kind.value])
const posterMode = ref<PosterMode>('auto')
const effectTemplate = ref<ImageEffectTemplate>('felt_3d_polaroid')
const posterModes = [
  { value: 'auto', label: '自动选择' },
  { value: 'text', label: '文生图' },
  { value: 'image', label: '图生图' },
]
const effectOptions = Object.entries(imageEffectTemplates).map(([value, label]) => ({ value, label }))
const isPreview = ipcMode === 'mock'
const rows = ref<Row[]>(props.dramas.map(({ id, name }) => ({ id, name, runs: [], busy: false, error: '' })))
const busy = computed(() => rows.value.some((row) => row.busy))
const statuses: Record<MaterialRun['state'], string> = { working: '处理中', done: '已生成', partial: '部分完成', failed: '未完成' }
let poll: number | undefined

async function load(row: Row): Promise<void> {
  row.busy = true
  row.error = ''
  try {
    const [context, runs] = await Promise.all([
      materialRequest('controller/materials/inspect', { dramaId: row.id }),
      materialRequest('controller/materials/list', { dramaId: row.id }),
    ])
    row.context = context
    row.runs = runs
    if (context.outputs.length === 1) row.outputId = context.outputs[0]?.id
  } catch (error) {
    row.error = errorMessage(error)
  } finally {
    row.busy = false
  }
}

function standaloneTarget(row: Row) {
  if (row.context?.outputs.length || !(kind.value === 'synopsis' || kind.value === 'poster' && posterMode.value !== 'image')) return
  return row.context?.standaloneOutput
}

function eligible(row: Row): boolean {
  return !row.busy && (kind.value === 'title' || !!(row.outputId || standaloneTarget(row))) &&
    !row.runs.some((run) => run.kind === kind.value && run.state === 'working')
}

const ready = computed(() => rows.value.filter(eligible))

async function update(row: Row, action: () => Promise<MaterialRun>): Promise<void> {
  if (row.busy) return
  row.busy = true
  row.error = ''
  try {
    const result = await action()
    row.runs = [result, ...row.runs.filter(({ id }) => id !== result.id)]
  } catch (error) {
    row.error = errorMessage(error)
  } finally {
    row.busy = false
  }
}

async function start(row: Row): Promise<void> {
  if (!eligible(row)) return
  const input: MaterialRequest = { dramaId: row.id, outputId: row.outputId ?? standaloneTarget(row)?.id, kind: kind.value }
  if (input.kind === 'poster') input.posterMode = posterMode.value
  if (input.kind === 'image_effects') input.effectTemplate = effectTemplate.value
  await update(row, () => materialRequest('controller/materials/start', input))
}

async function startBatch(): Promise<void> {
  for (const row of ready.value) await start(row)
}

async function chooseTitle(row: Row, title: string): Promise<void> {
  if (row.busy) return
  row.busy = true
  row.error = ''
  try {
    if (!await production.setOutputTitle(row, title, true)) {
      row.error = production.error || '新剧名保存失败，请重试'
      return
    }
    emit('titleSelected', title)
    emit('close')
  } finally {
    row.busy = false
  }
}

async function openDirectory(row: Row, id: string): Promise<void> {
  try {
    await materialRequest('controller/materials/open', { id })
  } catch (error) {
    row.error = errorMessage(error)
  }
}

onMounted(() => {
  void Promise.all(rows.value.map(load))
  poll = window.setInterval(() => {
    if (document.hidden) return
    for (const row of rows.value) {
      if (!row.busy) void refreshPending(row)
    }
  }, 10000)
})
onUnmounted(() => window.clearInterval(poll))

async function refreshPending(row: Row): Promise<void> {
  for (const run of row.runs.filter((item) => item.state === 'working')) {
    await update(row, () => materialRequest('controller/materials/check', { id: run.id }))
  }
}
</script>

<template>
  <a-modal :title="initialKind ? '生成' + kindLabel : '补图'" :open="true" :width="760" :footer="null" @cancel="emit('close')">
    <div class="section-space materials-dialog">
      <a-radio-group v-if="!initialKind" v-model:value="kind" :disabled="busy" aria-label="材料类型">
        <a-radio-button v-for="(label, value) in materialLabels" :key="value" :value="value">{{ label }}</a-radio-button>
      </a-radio-group>
      <p v-if="kind === 'cost'" class="materials-hint">根据转码成片生成报告，自动使用「设置 → 成本报表」中保存的印章和签名。</p>
      <p v-else-if="kind === 'title'" class="materials-hint">根据原剧名和可用的剧情生成候选，费用从 AI 余额扣除。选用候选后才会更新剧名。</p>
      <p v-else-if="kind === 'storyboard'" class="materials-hint">为前 4 集缺少过程图的成片生成分镜。每集两个镜头，含主画面、四宫格和 AI 画面分析，费用从 AI 余额扣除。</p>
      <template v-else-if="kind === 'poster'">
        <a-form-item label="生成方式" class="materials-option">
          <a-select v-model:value="posterMode" :options="posterModes" :disabled="busy" aria-label="海报生成方式" />
        </a-form-item>
        <p class="materials-hint">
          {{ posterMode === 'text' ? '提交剧名和可用的剧情简介。' : posterMode === 'image' ? '提交参考海报或成片截帧。' : '优先提交参考海报或成片截帧，缺少可用参考图时使用文生图。' }}
          费用从 AI 余额扣除。
        </p>
      </template>
      <template v-else-if="kind === 'image_effects'">
        <a-form-item label="特效模板" class="materials-option">
          <a-select v-model:value="effectTemplate" :options="effectOptions" :disabled="busy" aria-label="图像特效模板" />
        </a-form-item>
        <p class="materials-hint">使用参考海报或成片截帧，有清晰正面单人脸时效果更好。费用从 AI 余额扣除。</p>
      </template>
      <p v-else class="materials-hint">开始生成将提交源简介文本，费用从 AI 余额扣除。</p>
      <p v-if="initialKind === 'poster' || initialKind === 'synopsis'" class="materials-hint">生成完成后，可在剧目概览的「历史」中选用版本。</p>
      <a-alert v-if="isPreview" show-icon type="info" message="浏览器演示用示例成片。桌面版会读取本机文件并保存产物。" />
      <div v-for="row in rows" :key="row.id" class="materials-row">
        <a-space class="materials-row-heading" wrap>
          <strong>{{ row.context?.title || row.name }}</strong>
          <a-button v-if="!row.context" size="small" :loading="row.busy" @click="load(row)">读取资料</a-button>
        </a-space>
        <a-alert v-if="row.error" type="error" show-icon :message="row.error" />
        <a-button v-if="kind === 'title'" type="primary" :disabled="!eligible(row)" :loading="row.busy" @click="start(row)">生成新候选</a-button>
        <template v-else-if="row.context">
          <a-alert v-if="!row.context.outputs.length && !standaloneTarget(row)" type="warning" show-icon
            :message="kind === 'synopsis' || kind === 'poster' && posterMode !== 'image' ? '请先在设置中选择输出目录' : '暂无匹配的转码成片'" />
          <template v-else>
            <p v-if="standaloneTarget(row)" class="materials-hint">保存到 {{ standaloneTarget(row)?.directory }} 下的「制作材料」。</p>
            <a-form-item v-if="row.context.outputs.length > 1" label="成片目录">
              <a-select
                v-model:value="row.outputId" :disabled="row.busy" placeholder="选择成片目录"
                :options="row.context.outputs.map(item => ({ value: item.id, label: item.directory }))"
              />
            </a-form-item>
            <a-button v-if="rows.length === 1" type="primary" :disabled="!eligible(row)" :loading="row.busy" @click="start(row)">
              {{ row.runs.some(run => run.kind === kind && run.state === 'done') ? '重新生成' : '生成' }}{{ kindLabel }}
            </a-button>
          </template>
        </template>
        <div v-for="run in row.runs.filter(item => item.kind === kind).slice(0, 5)" :key="run.id" class="materials-run">
          <a-space wrap>
            <a-tag :color="run.state === 'done' ? 'success' : run.state === 'failed' ? 'warning' : 'processing'">{{ statuses[run.state] }}</a-tag>
            <span v-if="run.billingUnit === 'cny_micros' && run.settledAmount != null">实扣 {{ formatAIBalance(run.settledAmount) }}</span>
            <span v-else-if="run.billingUnit === 'cny_micros' && run.state === 'working' && run.amount != null">预估上限 {{ formatAIBalance(run.amount) }}</span>
            <span v-if="run.message">{{ run.message }}</span>
            <a-button v-if="run.directory && !isPreview" size="small" @click="openDirectory(row, run.id)">打开产物目录</a-button>
            <a-button v-if="run.state === 'working'" size="small" :disabled="row.busy"
              @click="update(row, () => materialRequest('controller/materials/check', { id: run.id }))">核对进度</a-button>
          </a-space>
          <p v-if="run.files?.length" class="materials-hint">{{ run.files.join('、') }}</p>
          <a-space v-if="kind === 'title' && run.titles?.length" class="title-choices" wrap>
            <a-button v-for="title in run.titles" :key="title" :disabled="row.busy" @click="chooseTitle(row, title)">使用「{{ title }}」</a-button>
          </a-space>
        </div>
      </div>
      <div v-if="rows.length > 1" class="materials-batch">
        <a-button type="primary" :disabled="!ready.length || busy" @click="startBatch">
          批量生成{{ kindLabel }}（{{ ready.length }} 部）
        </a-button>
      </div>
    </div>
  </a-modal>
</template>

<style scoped>
.materials-dialog { max-height: min(67vh, 720px); overflow: auto; padding: 2px 6px 4px 2px; }
.materials-row { display: grid; gap: var(--sp-2); padding: var(--sp-3); border: 1px solid var(--line); border-radius: var(--radius-md); }
.materials-row-heading { margin-bottom: var(--sp-1); }
.materials-row :deep(.ant-form-item) { margin-bottom: var(--sp-1); }
.materials-row > :deep(.ant-btn) { justify-self: start; }
.materials-hint { margin: 0; color: var(--ink-500); overflow-wrap: anywhere; }
.materials-option { margin-bottom: 0; max-width: 320px; }
.materials-run { border-top: 1px solid var(--line); padding-top: var(--sp-2); }
.title-choices { margin-top: var(--sp-2); }
.materials-batch { position: sticky; bottom: 0; display: flex; justify-content: flex-end; background: var(--surface); padding: var(--sp-2); }
</style>
