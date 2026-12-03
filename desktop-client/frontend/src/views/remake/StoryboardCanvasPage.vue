<script setup lang="ts">
import { ArrowDownOutlined, ArrowLeftOutlined, ArrowUpOutlined, DeleteOutlined, HolderOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons-vue'
import { App, Popconfirm as APopconfirm } from 'ant-design-vue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute } from 'vue-router'
import { canvasMentionIds, canvasMentionToken, canvasShotLimit, canvasTemplates, newCanvasShot, type CanvasProject, type CanvasShot } from '../../../../shared/storyboard-canvas'
import { assetKinds } from '../../../../shared/personal-assets'
import { errorMessage } from '../../api/settings'
import { canvasRequest } from '../../api/storyboard-canvas'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
import StoryboardCanvasTimeline from './StoryboardCanvasTimeline.vue'
import OriginalAssetDetails from './OriginalAssetDetails.vue'

const route = useRoute()
const { modal } = App.useApp()
const id = String(route.params.canvasId)
const project = ref<CanvasProject | null>(null)
const title = ref('')
const shots = ref<CanvasShot[]>([])
const selectedId = ref('')
const draggingId = ref('')
const dropTarget = ref('')
const loading = ref(true)
const saving = ref(false)
const loadError = ref('')
const saveError = ref('')
const originalId = ref('')
const propDraft = ref<{ name: string; description: string; shotId: string }>()
const markingProp = ref(false)
const propError = ref('')
const selected = computed(() => shots.value.find((shot) => shot.id === selectedId.value))
const selectedIndex = computed(() => shots.value.findIndex((shot) => shot.id === selectedId.value))
const shotLimit = computed(() => canvasShotLimit(project.value?.source))
const catalog = computed(() => project.value?.assets ?? [])
const selectedReferences = computed(() => {
  if (!selected.value) return []
  const ids = new Set(canvasMentionIds([selected.value.prompt, selected.value.dialogue].filter(Boolean).join('\n'), catalog.value))
  return catalog.value.filter(({ id }) => ids.has(id))
})
const mentionOptions = computed(() => catalog.value.map(({ id, kind, mention }) => ({
  value: id, label: assetKinds[kind].label + ' · ' + mention,
})))
const roleOptions = computed(() => [...new Set(shots.value.flatMap(({ roles }) => roles))]
  .filter(Boolean).map((role) => ({ label: role, value: role })))
const editable = computed(() => !!project.value && !project.value.archived && !saving.value)
const dirty = computed(() => !!project.value &&
  (title.value !== project.value.title || JSON.stringify(shots.value) !== JSON.stringify(project.value.shots)))

function accept(value: CanvasProject) {
  project.value = value
  title.value = value.title
  shots.value = value.shots.map((shot) => ({ ...shot, roles: [...shot.roles] }))
  if (!selected.value) selectedId.value = shots.value[0]?.id ?? ''
}

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const value = await canvasRequest('controller/canvas/read', { id })
    if (value) accept(value)
  } catch (cause) {
    loadError.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function save() {
  if (!project.value || !editable.value || !dirty.value || !title.value.trim()) return
  saving.value = true
  saveError.value = ''
  try {
    accept(await canvasRequest('controller/canvas/update', {
      id, revision: project.value.revision, title: title.value,
      shots: shots.value.map((shot) => ({ ...shot, roles: [...shot.roles] })),
    }))
  } catch (cause) {
    saveError.value = errorMessage(cause)
  } finally {
    saving.value = false
  }
}

function addShot() {
  if (!editable.value || shots.value.length >= shotLimit.value) return
  const shot = newCanvasShot(crypto.randomUUID())
  shots.value.push(shot)
  selectedId.value = shot.id
}

function insertMention(value: unknown) {
  const asset = catalog.value.find(({ id }) => id === value)
  if (!editable.value || !selected.value || !asset) return
  const token = canvasMentionToken(asset.mention)
  const prompt = [selected.value.prompt?.trimEnd(), token].filter(Boolean).join('\n')
  if (prompt.length <= 16000) selected.value.prompt = prompt
}

function openProp() {
  if (!editable.value || dirty.value || !selected.value?.source) return
  propError.value = ''
  propDraft.value = { name: '', description: '', shotId: selected.value.id }
}

async function markProp() {
  if (!project.value || !propDraft.value?.name.trim() || markingProp.value || dirty.value) return
  markingProp.value = true
  propError.value = ''
  try {
    accept(await canvasRequest('controller/canvas/addSourceProp', { id, revision: project.value.revision, ...propDraft.value }))
    propDraft.value = undefined
  } catch (cause) {
    propError.value = errorMessage(cause)
  } finally {
    markingProp.value = false
  }
}

function removeShot() {
  const index = selectedIndex.value
  if (!editable.value || index < 0) return
  shots.value.splice(index, 1)
  selectedId.value = (shots.value[index] ?? shots.value[index - 1])?.id ?? ''
}

function moveShot(from: number, to: number) {
  const shot = shots.value[from]
  if (!editable.value || !shot || to === from || to < 0 || to >= shots.value.length) return
  shots.value.splice(from, 1)
  shots.value.splice(to, 0, shot)
}

function beginDrag(event: DragEvent, shotId: string) {
  if (!editable.value || !event.dataTransfer) return
  event.dataTransfer.setData('text/plain', shotId)
  event.dataTransfer.effectAllowed = 'move'
  draggingId.value = shotId
}

function finishDrag() {
  draggingId.value = ''
  dropTarget.value = ''
}

function dropShot(targetId: string) {
  moveShot(shots.value.findIndex(({ id }) => id === draggingId.value), shots.value.findIndex(({ id }) => id === targetId))
  finishDrag()
}

function canLeave(): boolean | Promise<boolean> {
  if (saving.value) return false
  if (!dirty.value) return true
  return new Promise<boolean>((resolve) => {
    modal.confirm({
      title: '放弃未保存的画布修改？',
      content: '离开后未保存的镜头调整将丢失。',
      okText: '离开',
      cancelText: '继续编辑',
      centered: true,
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    })
  })
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (dirty.value || saving.value) event.preventDefault()
}

onBeforeRouteLeave(canLeave)
onBeforeRouteUpdate((to, from) => to.params.canvasId === from.params.canvasId || canLeave())
onMounted(() => {
  void load()
  window.addEventListener('beforeunload', beforeUnload)
})
onUnmounted(() => window.removeEventListener('beforeunload', beforeUnload))
</script>

<template>
  <div class="canvas-editor">
    <header class="editor-heading">
      <div>
        <RouteButton type="link" :to="{ name: RouteName.storyboardEntry }" class="canvas-back"><ArrowLeftOutlined /> 返回画布项目</RouteButton>
        <h1>{{ project?.title || '画布编辑' }}</h1>
      </div>
      <div v-if="project" class="editor-actions">
        <a-tag>{{ project.source ? '逐集解析' : project.template ? canvasTemplates[project.template]?.label : '空白画布' }}</a-tag>
        <RouteButton v-if="project.source" type="link" size="small"
          :to="{ name: RouteName.scriptFactoryDetail, params: { dramaId: project.source.dramaId }, query: { tab: 'analysis', episode: project.source.episode } }">返回剧本反推</RouteButton>
        <a-tag v-if="project.archived">已归档</a-tag>
        <template v-else>
          <span role="status">{{ saving ? '保存中' : dirty ? '有未保存的修改' : '已保存' }}</span>
          <a-button type="primary" :loading="saving" :disabled="!dirty || !title.trim()" @click="save"><SaveOutlined /> 保存画布</a-button>
        </template>
      </div>
    </header>
    <a-alert v-if="loadError" type="error" show-icon :message="loadError">
      <template #action><a-button size="small" @click="load">重试</a-button></template>
    </a-alert>
    <a-spin v-else-if="loading" aria-label="正在载入画布" />
    <a-empty v-else-if="!project" description="画布项目不存在" />
    <template v-else>
      <a-alert v-if="saveError" type="error" show-icon :message="saveError" />
      <a-alert v-if="project.archived" type="info" show-icon message="画布已归档。可在画布项目列表恢复编辑。" />
      <div class="editor-workspace">
        <section class="shot-board" aria-labelledby="canvas-shots-title">
          <header class="panel-heading">
            <div>
              <h2 id="canvas-shots-title">镜头画布</h2>
              <span>{{ shots.length }} 个镜头<span v-if="editable && shots.length > 1"> · 拖拽卡片调整顺序</span></span>
            </div>
            <a-button v-if="!project.archived" :disabled="!editable || shots.length >= shotLimit" @click="addShot"><PlusOutlined /> 添加镜头</a-button>
          </header>
          <div v-if="shots.length" class="shot-grid">
            <button v-for="(shot, index) in shots" :key="shot.id" type="button" class="shot-card"
              :aria-pressed="shot.id === selectedId" :class="{ 'is-drop-target': dropTarget === shot.id && draggingId !== shot.id }"
              :draggable="editable" @click="selectedId = shot.id" @dragstart="beginDrag($event, shot.id)"
              @dragover.prevent="draggingId && (dropTarget = shot.id)" @dragleave="dropTarget === shot.id && (dropTarget = '')"
              @drop.prevent="dropShot(shot.id)" @dragend="finishDrag">
              <span class="shot-card-header">
                <span>镜头 {{ String(index + 1).padStart(2, '0') }}</span>
                <HolderOutlined v-if="editable" aria-hidden="true" />
              </span>
              <strong>{{ shot.title || '未命名镜头' }}</strong>
              <span class="shot-description">{{ shot.description || '暂无画面描述' }}</span>
              <small>{{ shot.duration || '—' }} 秒<span v-if="shot.roles.length"> · {{ shot.roles.join('、') }}</span></small>
            </button>
          </div>
          <div v-else class="board-empty">
            <p>{{ project.archived ? '画布暂无镜头。' : '添加第一个镜头，开始编排画面。' }}</p>
          </div>
        </section>

        <aside class="inspector" aria-label="画布和镜头设置">
          <div class="editor-field">
            <label for="canvas-title">项目名称</label>
            <a-input id="canvas-title" v-model:value="title" :maxlength="80" :disabled="!editable" />
          </div>
          <template v-if="selected">
            <header class="panel-heading inspector-heading">
              <h2>镜头 {{ selectedIndex + 1 }}</h2>
              <a-space v-if="editable">
                <a-button size="small" aria-label="前移镜头" :disabled="selectedIndex === 0" @click="moveShot(selectedIndex, selectedIndex - 1)"><ArrowUpOutlined /></a-button>
                <a-button size="small" aria-label="后移镜头" :disabled="selectedIndex === shots.length - 1" @click="moveShot(selectedIndex, selectedIndex + 1)"><ArrowDownOutlined /></a-button>
                <APopconfirm title="移除这个镜头？" ok-text="移除" cancel-text="取消" @confirm="removeShot">
                  <a-button size="small" danger aria-label="移除镜头"><DeleteOutlined /></a-button>
                </APopconfirm>
              </a-space>
            </header>
            <div v-if="selected.source" class="editor-field">
              <span>原片 {{ (selected.source.startMs / 1000).toFixed(3) }}–{{ (selected.source.endMs / 1000).toFixed(3) }} 秒</span>
              <video v-if="selected.source.clip" class="shot-source" :key="selected.id" :src="selected.source.clip" :poster="selected.source.image" controls preload="none" />
              <img v-else-if="selected.source.image" class="shot-source" :src="selected.source.image" alt="原片分镜预览" />
              <a-button v-if="editable && project.source" size="small" :disabled="dirty" :title="dirty ? '保存画布后可标记' : undefined"
                @click="openProp">标记原片道具</a-button>
            </div>
            <div class="editor-field">
              <label for="shot-prompt">提示词</label>
              <a-textarea id="shot-prompt" v-model:value="selected.prompt" :maxlength="16000" :rows="4" :disabled="!editable" />
              <a-select v-if="mentionOptions.length && editable" :value="undefined" :options="mentionOptions" show-search
                option-filter-prop="label" placeholder="插入 @ 人物、场景或道具" aria-label="插入资产引用" @change="insertMention" />
              <a-space v-if="selectedReferences.length" wrap>
                <template v-for="asset in selectedReferences" :key="asset.id">
                  <RouteButton v-if="asset.version !== undefined" type="link" size="small"
                    :to="{ name: RouteName.personalAssets, query: { asset: asset.id, version: String(asset.version) } }">@{{ asset.mention }}</RouteButton>
                  <a-button v-else type="link" size="small" @click="originalId = asset.id">@{{ asset.mention }}</a-button>
                </template>
              </a-space>
            </div>
            <div class="editor-field">
              <label for="shot-title">镜头名称</label>
              <a-input id="shot-title" v-model:value="selected.title" :maxlength="80" :disabled="!editable" />
            </div>
            <div class="editor-field">
              <label for="shot-description">画面描述</label>
              <a-textarea id="shot-description" v-model:value="selected.description" :maxlength="4000" :rows="3" :disabled="!editable" />
            </div>
            <div class="editor-field">
              <label for="shot-roles">关联角色</label>
              <a-select id="shot-roles" v-model:value="selected.roles" mode="tags" :options="roleOptions" :disabled="!editable"
                placeholder="输入角色名后按回车" aria-label="关联角色" />
            </div>
            <div class="editor-field">
              <label for="shot-dialogue">台词</label>
              <a-textarea id="shot-dialogue" v-model:value="selected.dialogue" :maxlength="4000" :rows="2" :disabled="!editable" />
            </div>
            <div class="editor-field">
              <label for="shot-subtitle">字幕</label>
              <a-textarea id="shot-subtitle" v-model:value="selected.subtitle" :maxlength="4000" :rows="2" :disabled="!editable" />
            </div>
            <div class="editor-field">
              <label for="shot-duration">镜头时长（秒）</label>
              <a-input-number id="shot-duration" v-model:value="selected.duration" :min="selected.source ? 0.001 : 1"
                :max="selected.source ? 7200 : 60" :precision="selected.source ? 3 : 0" :disabled="!editable" />
            </div>
          </template>
        </aside>
        <StoryboardCanvasTimeline :shots="shots" class="editor-timeline" @select="selectedId = $event" />
      </div>
    </template>
  </div>
  <a-modal :open="!!originalId" title="原片引用" :footer="null" width="680px" @cancel="originalId = ''">
    <OriginalAssetDetails v-if="originalId" :selection="{ canvasId: id, sourceId: originalId }" />
  </a-modal>
  <a-modal :open="!!propDraft" title="标记原片道具" ok-text="添加引用" cancel-text="取消" :confirm-loading="markingProp"
    :ok-button-props="{ disabled: !propDraft?.name.trim() }" @cancel="!markingProp && (propDraft = undefined)" @ok="markProp">
    <a-alert v-if="propError" type="error" show-icon :message="propError" />
    <a-form v-if="propDraft" layout="vertical">
      <a-form-item label="道具名称"><a-input v-model:value="propDraft.name" :maxlength="80" /></a-form-item>
      <a-form-item label="道具说明"><a-textarea v-model:value="propDraft.description" :rows="2" :maxlength="2000" /></a-form-item>
    </a-form>
  </a-modal>
</template>

<style scoped lang="scss" src="./StoryboardCanvasPage.scss"></style>
