<script setup lang="ts">
import { ArrowRightOutlined, FolderOpenOutlined, PlusOutlined } from '@ant-design/icons-vue'
import { Segmented } from 'ant-design-vue'
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { canvasTemplates, summarizeCanvas, type CanvasSummary, type CanvasTemplateId } from '../../../../shared/storyboard-canvas'
import { errorMessage } from '../../api/settings'
import { canvasRequest } from '../../api/storyboard-canvas'
import { RouteName } from '../../router/names'

const router = useRouter()
const projects = ref<CanvasSummary[]>([])
const loading = ref(true)
const loadError = ref('')
const actionError = ref('')
const changing = ref('')
const filter = ref('all')
const filters = [
  { label: '全部', value: 'all' }, { label: '草稿', value: 'draft' }, { label: '归档', value: 'archived' },
]
const shownProjects = computed(() => projects.value.filter((item) => filter.value === 'all' || item.archived === (filter.value === 'archived')))
const emptyTitles: Record<string, string> = { all: '画布还是空的', draft: '暂无草稿画布', archived: '暂无归档画布' }
const name = ref('')
const template = ref<CanvasTemplateId | ''>('')
const templates = [{ label: '空白画布', value: '' }, ...Object.entries(canvasTemplates).map(([value, item]) => ({
  value, label: item.label,
}))]
const createOpen = ref(false)
const createError = ref('')
const creating = ref(false)
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function suggestedName(id: CanvasTemplateId | '') {
  return id ? canvasTemplates[id].label + '画布' : ''
}

watch(template, (next, previous) => {
  if (!name.value.trim() || name.value === suggestedName(previous)) name.value = suggestedName(next)
}, { flush: 'sync' })

function openCreate(id: CanvasTemplateId | '' = '') {
  template.value = id
  name.value = suggestedName(id)
  createError.value = ''
  createOpen.value = true
}

function editor(id: string) {
  return { name: RouteName.storyboardCanvas, params: { canvasId: id } }
}

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    projects.value = await canvasRequest('controller/canvas/list', undefined)
  } catch (cause) {
    loadError.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function create() {
  if (creating.value || !name.value.trim()) return
  creating.value = true
  createError.value = ''
  try {
    const project = await canvasRequest('controller/canvas/create', { title: name.value, template: template.value || null })
    projects.value = [summarizeCanvas(project), ...projects.value.filter(({ id }) => id !== project.id)]
    filter.value = 'all'
    createOpen.value = false
    await router.push(editor(project.id))
  } catch (cause) {
    createError.value = errorMessage(cause)
  } finally {
    creating.value = false
  }
}

async function toggleArchive(item: CanvasSummary) {
  if (changing.value) return
  changing.value = item.id
  actionError.value = ''
  try {
    const project = await canvasRequest('controller/canvas/update', { id: item.id, revision: item.revision, archived: !item.archived })
    projects.value = [summarizeCanvas(project), ...projects.value.filter(({ id }) => id !== item.id)]
  } catch (cause) {
    actionError.value = errorMessage(cause)
    await load()
  } finally {
    changing.value = ''
  }
}

onMounted(load)
</script>

<template>
  <div class="canvas-studio">
    <header class="studio-heading">
      <div>
        <h1>分镜画布创作台</h1>
        <p>从一个故事节奏开始，编排镜头、关联角色，编辑台词和字幕，在时间轴上预览。</p>
      </div>
      <a-button type="primary" size="large" @click="openCreate()"><PlusOutlined /> 新建画布项目</a-button>
    </header>

    <section class="template-grid" aria-label="内置短剧模板">
      <button v-for="(item, id) in canvasTemplates" :key="id" class="template-card" type="button"
        :aria-label="'使用' + item.label + '模板'" :style="{ '--template-accent': item.color }" @click="openCreate(id)">
        <span class="template-glyph" aria-hidden="true">{{ item.glyph }}</span>
        <strong>{{ item.label }}</strong>
        <span class="template-description">{{ item.description }}</span>
        <span class="template-action">使用模板 <ArrowRightOutlined /></span>
      </button>
    </section>

    <section class="canvas-projects" aria-labelledby="canvas-projects-title">
      <header class="projects-heading">
        <h2 id="canvas-projects-title">画布项目</h2>
        <Segmented v-model:value="filter" :options="filters" aria-label="筛选画布项目" />
      </header>
      <a-alert v-if="actionError" type="error" show-icon :message="actionError" class="projects-alert" />
      <a-alert v-if="loadError" type="error" show-icon :message="loadError">
        <template #action><a-button size="small" @click="load">重试</a-button></template>
      </a-alert>
      <div v-else-if="loading" class="projects-empty"><a-spin aria-label="正在加载画布项目" /></div>
      <div v-else-if="!shownProjects.length" class="projects-empty">
        <FolderOpenOutlined class="empty-icon" aria-hidden="true" />
        <h3>{{ emptyTitles[filter] }}</h3>
        <template v-if="filter !== 'archived'">
          <p>选一个模板，或从空白画布添加第一个镜头。</p>
          <a-button type="primary" @click="openCreate()"><PlusOutlined /> 新建画布</a-button>
        </template>
      </div>
      <div v-else class="project-grid">
        <article v-for="item in shownProjects" :key="item.id" class="project-card">
          <RouterLink :to="editor(item.id)" class="project-link">
            <strong>{{ item.title }}</strong>
            <span>{{ item.template ? canvasTemplates[item.template]?.label : '空白画布' }} · {{ item.shotCount }} 个镜头</span>
            <span>更新于 {{ dateFormat.format(new Date(item.updatedAt)) }}</span>
          </RouterLink>
          <div class="project-actions">
            <a-tag>{{ item.archived ? '已归档' : '草稿' }}</a-tag>
            <a-button type="text" size="small" :loading="changing === item.id" :disabled="!!changing && changing !== item.id"
              :aria-label="(item.archived ? '恢复' : '归档') + item.title" @click="toggleArchive(item)">
              {{ item.archived ? '恢复' : '归档' }}
            </a-button>
          </div>
        </article>
      </div>
    </section>

    <a-modal v-model:open="createOpen" title="新建画布项目" ok-text="创建画布" cancel-text="取消"
      :confirm-loading="creating" :ok-button-props="{ disabled: !name.trim() }"
      :cancel-button-props="{ disabled: creating }" :closable="!creating" :keyboard="!creating" :mask-closable="false" @ok="create">
      <a-form layout="vertical" class="create-form" @submit.prevent="create">
        <a-form-item label="项目名称"><a-input v-model:value="name" :maxlength="80" aria-label="项目名称" placeholder="输入画布项目名称" :disabled="creating" /></a-form-item>
        <a-form-item label="起始模板"><a-select v-model:value="template" :options="templates" aria-label="起始模板" :disabled="creating" /></a-form-item>
        <a-alert v-if="createError" type="error" show-icon :message="createError" />
      </a-form>
    </a-modal>
  </div>
</template>

<style scoped>
.canvas-studio {
  --canvas-serif: 'Songti SC', 'Noto Serif CJK SC', SimSun, Georgia, serif;
  container-type: inline-size;
}
.studio-heading, .projects-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--sp-4);
}
.studio-heading { margin: var(--sp-3) 0 var(--sp-6); }
.studio-heading h1, .projects-heading h2 {
  margin: 0;
  font-family: var(--canvas-serif);
  font-weight: 700;
  color: var(--ink-900);
}
.studio-heading h1 { font-size: clamp(28px, 4cqi, 39px); line-height: 1.2; }
.studio-heading p { margin: var(--sp-3) 0 0; color: var(--ink-500); line-height: 1.7; }
.template-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 134px), 1fr));
  gap: var(--sp-3);
}
.template-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
  min-height: 168px;
  padding: var(--sp-4) var(--sp-3) var(--sp-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: radial-gradient(ellipse at 14% 0%, color-mix(in srgb, var(--template-accent) 22%, transparent), transparent 72%), var(--surface);
  color: var(--ink-900);
  text-align: left;
  font: inherit;
  cursor: pointer;
  transition: border-color 160ms ease, box-shadow 160ms ease;
}
.template-card:hover, .template-card:focus-visible {
  border-color: color-mix(in srgb, var(--template-accent) 68%, var(--ink-900));
  box-shadow: var(--card-shadow);
}
.template-glyph {
  margin-bottom: var(--sp-2);
  font: 700 41px/1 var(--canvas-serif);
  color: color-mix(in srgb, var(--template-accent) 62%, var(--ink-900));
}
.template-card strong { font-size: 14px; }
.template-description { margin: var(--sp-1) 0 var(--sp-2); color: var(--ink-500); font-size: 12px; line-height: 1.55; }
.template-action { margin-top: auto; color: var(--ink-700); font-size: 12px; }
.template-action :deep(svg) { margin-left: 2px; }
.canvas-projects { margin-top: var(--sp-10); }
.projects-heading { margin-bottom: var(--sp-4); }
.projects-heading h2 { font-size: 26px; }
.projects-alert { margin-bottom: var(--sp-3); }
.projects-empty {
  display: grid;
  min-height: 226px;
  padding: var(--sp-6) var(--sp-3);
  place-content: center;
  justify-items: center;
  text-align: center;
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-lg);
  color: var(--ink-500);
}
.projects-empty h3 { margin: var(--sp-2) 0 0; font-size: 17px; color: var(--ink-800); }
.projects-empty p { margin: var(--sp-1) 0 var(--sp-4); }
.empty-icon { font-size: 24px; color: var(--ink-400); }
.project-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr));
  gap: var(--sp-3);
}
.project-card { padding: var(--sp-3); background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); }
.project-link { display: grid; gap: var(--sp-1); color: var(--ink-500); font-size: 12px; }
.project-link strong { color: var(--ink-900); font-size: 16px; overflow-wrap: anywhere; }
.project-link:hover strong { color: var(--signal); }
.project-actions { display: flex; justify-content: space-between; align-items: center; margin-top: var(--sp-3); }
.create-form { margin-top: var(--sp-5); }
@media (prefers-reduced-motion: reduce) { .template-card { transition: none; } }
</style>
