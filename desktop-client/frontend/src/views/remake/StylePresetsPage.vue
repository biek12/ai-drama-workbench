<script setup lang="ts">
import { CopyOutlined, PlusOutlined, StarOutlined } from '@ant-design/icons-vue'
import { App, Popconfirm as APopconfirm, Segmented as ASegmented } from 'ant-design-vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { AssetPolishQuote } from '../../../../shared/personal-assets'
import { composeVisualPrompt, emptyStyleDraft, styleFields, validateStyleDraft, type StyleDraft, type StylePreset, type StyleVersion } from '../../../../shared/style-presets'
import { errorMessage } from '../../api/settings'
import { styleRequest } from '../../api/style-presets'
import PageHeading from '../../components/PageHeading.vue'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
import { ipcMode } from '../../utils/ipcRenderer'

const { message } = App.useApp()
const styles = ref<StylePreset[]>([])
const tab = ref<StylePreset['source']>('system')
const selection = ref('')
const query = ref('')
const loading = ref(false)
const loadError = ref('')
const editor = ref(false)
const draft = ref<StyleDraft>(emptyStyleDraft())
const editing = ref<StyleVersion>()
const saving = ref(false)
const removing = ref(false)
const editorError = ref('')
const polishOpen = ref(false)
const polishing = ref(false)
const pending = ref<{ quote: AssetPolishQuote; submitted: boolean }>()
const suggestion = ref('')
const promptMode = ref<'image' | 'video'>('video')
const sampleShot = { image: '侧面中景。来客停在窗前，一只手即将抬起，窗框和人物形成前后景。',
  video: '来客停在窗前，抬手轻敲两下。镜头从侧面中景缓慢推进，落幅停在来客的眼神。' }
const demo = ipcMode === 'mock'
let disposed = false

const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  return styles.value.filter((item) => item.source === tab.value && (!term ||
    [item.name, ...styleFields.map(({ key }) => item[key])].some((value) => value.toLowerCase().includes(term))))
})
const selected = computed(() => visible.value.find(({ id }) => id === selection.value) ?? visible.value[0])
const promptPreview = computed(() => selected.value ? composeVisualPrompt(sampleShot[promptMode.value], selected.value, promptMode.value) : '')
const canSave = computed(() => !!draft.value.name.trim() && styleFields.some(({ key }) => draft.value[key].trim()))
watch(tab, () => { query.value = ''; selection.value = '' }, { flush: 'sync' })

async function load() {
  loading.value = true
  loadError.value = ''
  try { styles.value = await styleRequest('controller/styles/list', undefined) }
  catch (cause) { loadError.value = errorMessage(cause) }
  finally { loading.value = false }
}

function openEditor(preset?: StylePreset, copy = false) {
  editing.value = preset && !copy ? { id: preset.id, version: preset.version } : undefined
  draft.value = emptyStyleDraft()
  if (preset) {
    draft.value.name = copy ? Array.from(preset.name).slice(0, 56).join('') + ' 副本' : preset.name
    for (const { key } of styleFields) draft.value[key] = preset[key]
  }
  editorError.value = ''
  suggestion.value = ''
  editor.value = true
}

function clearQuote() {
  const current = pending.value
  pending.value = undefined
  polishOpen.value = false
  if (current && !current.submitted) void styleRequest('controller/styles/discardPolish', current.quote).catch(() => undefined)
}

function closeEditor() {
  if (saving.value || polishing.value) return
  clearQuote()
  editor.value = false
}

async function save() {
  if (saving.value || polishing.value) return
  saving.value = true
  editorError.value = ''
  try {
    const saved = await styleRequest('controller/styles/save', { draft: validateStyleDraft(draft.value), existing: editing.value })
    styles.value = [...styles.value.filter(({ id }) => id !== saved.id), saved]
    tab.value = 'personal'
    query.value = ''
    selection.value = saved.id
    clearQuote()
    editor.value = false
    void message.success('个人预设已保存')
  } catch (cause) { editorError.value = errorMessage(cause) }
  finally { saving.value = false }
}

async function remove(preset: StylePreset) {
  if (removing.value) return
  removing.value = true
  try {
    await styleRequest('controller/styles/remove', { id: preset.id, version: preset.version })
    styles.value = styles.value.filter(({ id }) => id !== preset.id)
    void message.success('个人预设已移除')
  } catch (cause) { void message.error(errorMessage(cause)) }
  finally { removing.value = false }
}

async function preparePolish() {
  if (polishing.value || !draft.value.name.trim()) return
  if (pending.value) { polishOpen.value = true; return }
  polishing.value = true
  editorError.value = ''
  try {
    const quote = await styleRequest('controller/styles/quotePolish', validateStyleDraft(draft.value, false))
    if (disposed) {
      void styleRequest('controller/styles/discardPolish', quote).catch(() => undefined)
      return
    }
    pending.value = { quote, submitted: false }
    polishOpen.value = true
  } catch (cause) { editorError.value = errorMessage(cause) }
  finally { polishing.value = false }
}

async function submitPolish() {
  const current = pending.value
  if (polishing.value || !current) return
  current.submitted = true
  polishing.value = true
  try {
    const result = await styleRequest('controller/styles/polish', current.quote)
    if (disposed) return
    if (result.state === 'working') { void message.info('AI 仍在润色，可以继续查询本次结果'); return }
    clearQuote()
    if (result.state === 'failed') { editorError.value = result.message || 'AI 润色失败，请重试'; return }
    suggestion.value = validateStyleDraft({ ...emptyStyleDraft(), name: draft.value.name, direction: result.description }).direction
  } catch (cause) { void message.error(errorMessage(cause)) }
  finally { polishing.value = false }
}

function closePolish() {
  if (polishing.value) return
  if (pending.value?.submitted) polishOpen.value = false
  else clearQuote()
}

async function copyPrompt() {
  try {
    await navigator.clipboard.writeText(promptPreview.value)
    void message.success('示例提示词已复制')
  } catch (cause) { void message.error(errorMessage(cause)) }
}

onMounted(load)
onUnmounted(() => { disposed = true; clearQuote() })
</script>

<template>
  <PageHeading title="风格预设库" description="为分镜画面和视频复用同一套视觉设定。">
    <a-space wrap>
      <RouteButton :to="{ name: RouteName.scriptFactory }">前往剧本逆向工厂</RouteButton>
      <a-button type="primary" @click="openEditor()"><template #icon><PlusOutlined /></template>新建风格</a-button>
    </a-space>
  </PageHeading>

  <a-alert v-if="loadError" type="error" show-icon :message="loadError">
    <template #action><a-button size="small" @click="load">重试</a-button></template>
  </a-alert>
  <a-spin :spinning="loading">
    <div class="style-library workbench-panel">
      <aside class="style-list" aria-label="风格预设">
        <a-tabs v-model:active-key="tab" size="small">
          <a-tab-pane key="system" tab="系统预设" />
          <a-tab-pane key="personal" tab="个人预设" />
        </a-tabs>
        <a-input v-model:value="query" allow-clear aria-label="搜索风格" placeholder="搜索风格、色彩或材质" />
        <div v-if="visible.length" class="style-choices">
          <button v-for="preset in visible" :key="preset.id" type="button" class="style-choice" :aria-pressed="selected?.id === preset.id"
            @click="selection = preset.id">
            <strong>{{ preset.name }}</strong>
            <span v-if="preset.medium || preset.palette">{{ preset.medium || preset.palette }}</span>
          </button>
        </div>
        <a-empty v-else :description="query.trim() ? '没有匹配的风格' : tab === 'personal' ? '还没有个人预设' : '暂无系统预设'">
          <a-button v-if="tab === 'personal' && !query.trim()" @click="openEditor()">新建风格</a-button>
        </a-empty>
      </aside>

      <section v-if="selected" class="style-details" aria-labelledby="style-details-heading">
        <header class="style-detail-heading">
          <div>
            <span class="style-meta">{{ selected.source === 'system' ? '系统预设' : '个人预设' }} · v{{ selected.version }}</span>
            <h2 id="style-details-heading">{{ selected.name }}</h2>
          </div>
          <a-space wrap>
            <a-button v-if="selected.source === 'system'" @click="openEditor(selected, true)">复制为个人预设</a-button>
            <template v-else>
              <a-button @click="openEditor(selected)">编辑</a-button>
              <APopconfirm title="移除这个个人预设？" description="已应用到剧目的版本仍可使用。" ok-text="移除" cancel-text="取消" @confirm="remove(selected)">
                <a-button danger :loading="removing">移除</a-button>
              </APopconfirm>
            </template>
          </a-space>
        </header>
        <dl class="style-properties">
          <template v-for="field in styleFields" :key="field.key">
            <div v-if="selected[field.key]"><dt>{{ field.label }}</dt><dd>{{ selected[field.key] }}</dd></div>
          </template>
        </dl>
        <section class="style-preview" aria-labelledby="style-preview-heading">
          <div class="style-detail-heading">
            <div><h3 id="style-preview-heading">提示词示例</h3><p>同一镜头套用当前预设后的生成输入。</p></div>
            <a-space wrap>
              <ASegmented v-model:value="promptMode" size="small" :options="[{ value: 'image', label: '分镜图' }, { value: 'video', label: '视频' }]" aria-label="提示词用途" />
              <a-button size="small" @click="copyPrompt"><template #icon><CopyOutlined /></template>复制</a-button>
            </a-space>
          </div>
          <pre>{{ promptPreview }}</pre>
        </section>
      </section>
      <div v-else class="style-empty-detail">选择一个预设查看生成提示词。</div>
    </div>
  </a-spin>

  <a-modal :open="editor" :title="editing ? '编辑个人风格' : '新建个人风格'" width="min(760px, 96vw)"
    ok-text="保存预设" cancel-text="取消" :confirm-loading="saving" :closable="!polishing && !saving"
    :keyboard="!polishing && !saving" :mask-closable="false" :cancel-button-props="{ disabled: polishing || saving }"
    :ok-button-props="{ disabled: !canSave || polishing || !!suggestion }" @ok="save" @cancel="closeEditor">
    <a-alert v-if="editorError" type="error" show-icon :message="editorError" class="style-editor-alert" />
    <a-form layout="vertical" :disabled="polishing || saving">
      <a-form-item label="风格名称" html-for="style-name" required><a-input id="style-name" v-model:value="draft.name" :maxlength="60" /></a-form-item>
      <div class="style-form-grid">
        <a-form-item v-for="field in styleFields.filter(({ key }) => key !== 'direction')" :key="field.key" :label="field.label" :html-for="'style-' + field.key">
          <a-textarea :id="'style-' + field.key" v-model:value="draft[field.key]" :maxlength="field.limit" :placeholder="field.placeholder" :auto-size="{ minRows: 2, maxRows: 4 }" />
        </a-form-item>
      </div>
      <div class="style-detail-heading style-direction-heading">
        <label for="style-direction">补充视觉要求</label>
        <a-button type="link" size="small" :loading="polishing" :disabled="saving || !draft.name.trim()" @click="preparePolish">
          <template #icon><StarOutlined /></template>{{ pending?.submitted ? '查看润色结果' : 'AI 润色' }}
        </a-button>
      </div>
      <a-textarea id="style-direction" v-model:value="draft.direction" :maxlength="320" :rows="3" show-count placeholder="例如让画面保持通透，阴影保留细节和环境反光" />
    </a-form>
    <section v-if="suggestion" class="style-suggestion" aria-label="AI 润色建议">
      <strong>{{ demo ? '示例润色建议' : 'AI 润色建议' }}</strong>
      <p>{{ suggestion }}</p>
      <a-space wrap>
        <a-button type="primary" size="small" @click="draft.direction = suggestion; suggestion = ''">使用建议</a-button>
        <a-button size="small" @click="suggestion = ''">保留原文</a-button>
      </a-space>
    </section>
  </a-modal>

  <a-modal :open="polishOpen" title="AI 润色风格" :ok-text="pending?.submitted ? '继续查询' : '确认润色'"
    :cancel-text="pending?.submitted ? '稍后查看' : '取消'" :confirm-loading="polishing"
    :closable="!polishing" :keyboard="!polishing" :mask-closable="false" :cancel-button-props="{ disabled: polishing }" @ok="submitPolish" @cancel="closePolish">
    <p v-if="demo">浏览器预览提供示例润色结果。</p>
    <template v-else-if="pending">
      <p>将风格名称和当前设定发送给 AI。你可以检查建议，再决定是否使用。</p>
      <p><strong>报价 ¥ {{ (pending.quote.amount / 1_000_000).toLocaleString('zh-CN', { maximumFractionDigits: 6 }) }}</strong></p>
    </template>
  </a-modal>
</template>

<style scoped lang="scss">
.style-library {
  display: grid;
  grid-template-columns: minmax(210px, 260px) minmax(0, 1fr);
  overflow: hidden;
  border: 1px solid var(--line);
  background: var(--surface);
  box-shadow: var(--card-shadow);
}
.style-list {
  padding: var(--sp-4);
  border-right: 1px solid var(--line);
}
.style-choices {
  display: grid;
  gap: var(--sp-1);
  margin-top: var(--sp-3);
}
.style-choice {
  display: grid;
  gap: var(--sp-1);
  padding: var(--sp-3);
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--ink-900);
  cursor: pointer;
  font: inherit;
  text-align: left;
  overflow-wrap: anywhere;
}
.style-choice:hover, .style-choice[aria-pressed='true'] {
  background: var(--signal-soft);
}
.style-choice[aria-pressed='true'] {
  border-color: var(--signal);
}
.style-choice span, .style-meta, .style-preview p, .style-empty-detail {
  color: var(--ink-500);
  font-size: 13px;
}
.style-details {
  min-width: 0;
  padding: var(--sp-5);
}
.style-detail-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--sp-2);
}
.style-detail-heading h2, .style-detail-heading h3, .style-preview p {
  margin: 0;
  overflow-wrap: anywhere;
}
.style-detail-heading h2 {
  margin-top: var(--sp-1);
}
.style-properties {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--sp-3) var(--sp-4);
  margin: var(--sp-4) 0;
}
.style-properties > div {
  padding-top: var(--sp-2);
  border-top: 1px solid var(--line);
  overflow-wrap: anywhere;
}
.style-properties dt {
  color: var(--ink-500);
  font-size: 13px;
}
.style-properties dd {
  margin: var(--sp-1) 0 0;
  white-space: pre-wrap;
}
.style-preview {
  padding-top: var(--sp-3);
  border-top: 1px solid var(--line);
}
.style-preview pre {
  margin: var(--sp-3) 0 0;
  padding: var(--sp-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  line-height: 1.7;
}
.style-empty-detail {
  display: grid;
  min-height: 280px;
  place-items: center;
  padding: var(--sp-4);
}
.style-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: var(--sp-4);
}
.style-editor-alert, .style-direction-heading {
  margin-bottom: var(--sp-2);
}
.style-suggestion {
  margin-top: var(--sp-4);
  padding: var(--sp-3);
  background: var(--signal-soft);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
}
.style-suggestion p {
  margin: var(--sp-2) 0 var(--sp-3);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
@media (max-width: 760px) {
  .style-library {
    grid-template-columns: minmax(0, 1fr);
  }
  .style-list {
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }
  .style-choices {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  }
}
@media (max-width: 470px) {
  .style-properties, .style-form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
:root[data-theme='glow'] .style-list {
  border-right-color: transparent;
  border-bottom-color: transparent;
  background: rgb(214 227 242 / 34%);
}
:root[data-theme='glow'] .style-choice:hover {
  background: rgb(255 255 255 / 50%);
}
:root[data-theme='glow'] .style-choice[aria-pressed='true'] {
  border-color: transparent;
  background: rgb(255 255 255 / 86%);
  box-shadow: inset 0 1px 0 #fff, 0 6px 16px -4px rgb(24 46 76 / 10%);
}
:root[data-theme='glow'] .style-properties > div {
  border-top-color: transparent;
  padding: var(--sp-3);
  border-radius: var(--radius-md);
  background: rgb(255 255 255 / 44%);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 80%);
}
:root[data-theme='glow'] .style-preview {
  border-top-color: transparent;
}
:root[data-theme='glow'] .style-preview pre {
  border-color: transparent;
  background: var(--glass-well);
  box-shadow: inset 0 1px 2px rgb(24 46 76 / 5%), inset 0 -1px 0 rgb(255 255 255 / 74%);
}
:root[data-theme='glow'] .style-suggestion {
  border-color: transparent;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 72%);
}
</style>
