<script setup lang="ts">
import { ArrowDownOutlined, ArrowLeftOutlined, ArrowUpOutlined, DeleteOutlined, HolderOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons-vue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute } from 'vue-router'
import { canvasMaxShots, canvasTemplates, newCanvasShot, type CanvasProject, type CanvasShot } from '../../../../shared/storyboard-canvas'
import { errorMessage } from '../../api/settings'
import { canvasRequest } from '../../api/storyboard-canvas'
import RouteButton from '../../components/RouteButton.vue'
import { RouteName } from '../../router/names'
import StoryboardCanvasTimeline from './StoryboardCanvasTimeline.vue'

const route = useRoute()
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
const selected = computed(() => shots.value.find((shot) => shot.id === selectedId.value))
const selectedIndex = computed(() => shots.value.findIndex((shot) => shot.id === selectedId.value))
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
  if (!editable.value || shots.value.length >= canvasMaxShots) return
  const shot = newCanvasShot(crypto.randomUUID())
  shots.value.push(shot)
  selectedId.value = shot.id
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

function canLeave() {
  return !saving.value && (!dirty.value || window.confirm('画布有未保存的修改，确定离开吗？'))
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
        <a-tag>{{ project.template ? canvasTemplates[project.template]?.label : '空白画布' }}</a-tag>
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
            <a-button v-if="!project.archived" :disabled="!editable || shots.length >= canvasMaxShots" @click="addShot"><PlusOutlined /> 添加镜头</a-button>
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
                <a-popconfirm title="移除这个镜头？" ok-text="移除" cancel-text="取消" @confirm="removeShot">
                  <a-button size="small" danger aria-label="移除镜头"><DeleteOutlined /></a-button>
                </a-popconfirm>
              </a-space>
            </header>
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
              <a-input-number id="shot-duration" v-model:value="selected.duration" :min="1" :max="60" :precision="0" :disabled="!editable" />
            </div>
          </template>
        </aside>
        <StoryboardCanvasTimeline :shots="shots" class="editor-timeline" @select="selectedId = $event" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.canvas-editor { display: grid; gap: var(--sp-4); }
.editor-heading, .editor-actions, .panel-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--sp-2);
}
.editor-heading h1 { margin: var(--sp-1) 0 0; font-size: 28px; overflow-wrap: anywhere; }
.canvas-back { padding: 0; }
.editor-actions span { color: var(--ink-500); }
.editor-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(280px, 330px);
  grid-template-rows: auto 1fr;
  align-items: start;
  gap: var(--sp-4);
}
.shot-board, .inspector { min-width: 0; padding: var(--sp-4); border: 1px solid var(--line); border-radius: var(--radius-lg); background: var(--surface); }
.shot-board {
  min-height: 280px;
  background-image: radial-gradient(color-mix(in srgb, var(--line) 65%, transparent) 1px, transparent 1px);
  background-size: 16px 16px;
}
.inspector { grid-row: span 2; }
.panel-heading h2 { margin: 0; font-size: 16px; }
.panel-heading span { font-size: 12px; color: var(--ink-500); }
.shot-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 172px), 1fr)); gap: var(--sp-3); margin-top: var(--sp-4); }
.shot-card {
  display: grid;
  gap: var(--sp-2);
  min-width: 0;
  padding: var(--sp-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
  color: var(--ink-900);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.shot-card[draggable='true'] { cursor: grab; }
.shot-card[aria-pressed='true'] { background: var(--signal-soft); border-color: var(--signal); }
.shot-card.is-drop-target { outline: 2px solid var(--signal); }
.shot-card-header { display: flex; align-items: center; justify-content: space-between; font: 12px var(--font-mono); }
.shot-card strong, .shot-card small, .shot-description { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.shot-card strong, .shot-card small { white-space: nowrap; }
.shot-description { display: -webkit-box; min-height: 3em; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }
.shot-card small, .shot-description { color: var(--ink-700); }
.board-empty { display: grid; min-height: 184px; place-content: center; color: var(--ink-500); text-align: center; }
.board-empty p { margin: 0; }
.inspector-heading { margin: var(--sp-4) 0 var(--sp-3); padding-top: var(--sp-3); border-top: 1px solid var(--line); }
.editor-field { display: grid; gap: var(--sp-1); margin-bottom: var(--sp-3); }
.editor-field:last-child { margin-bottom: 0; }
.editor-field label { font-size: 13px; color: var(--ink-700); }
.editor-timeline { grid-column: 1; min-width: 0; }
@media (max-width: 980px) {
  .editor-workspace { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto; }
  .inspector { grid-row: auto; }
}
</style>
