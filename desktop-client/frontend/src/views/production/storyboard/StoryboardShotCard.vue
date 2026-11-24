<script setup lang="ts">
import { PlayCircleOutlined } from '@ant-design/icons-vue'
import { computed, ref } from 'vue'
import type { MaterialRun, ShotNotes, StoryboardCharacter, StoryboardShot } from '../../../../../shared/materials'

const props = defineProps<{
  shot: StoryboardShot
  index: number
  notes: ShotNotes
  characters: StoryboardCharacter[]
  runs: MaterialRun[]
  script: string
  saving: boolean
}>()
const emit = defineEmits<{
  preview: [kind: 'source' | 'generated', id?: string]
  save: [notes: ShotNotes, saved?: () => void]
  generate: [prompt: string]
}>()
const tab = ref('description')
const still = ref<number>()
const editing = ref(false)
const edit = ref<ShotNotes>()
const selectedStill = computed(() => still.value === undefined ? props.shot : props.shot.grid[still.value] ?? props.shot)
const duration = computed(() => props.shot.beginSeconds !== undefined && props.shot.endSeconds !== undefined
  ? (props.shot.endSeconds - props.shot.beginSeconds).toFixed(2) + ' 秒' : '—')
const checkOptions = ['人物外观', '服装与道具', '场景连续性', '光线与色调'].map((value) => ({ label: value, value }))
const selectedVideo = computed(() => props.runs.find(({ id, state }) => id === props.notes.selectedVideoId && state === 'done'))
const characterOptions = computed(() => props.characters.map(({ id, name }) => ({ value: id, label: name })))
const linkedCharacters = computed(() => props.characters.filter(({ id }) => props.notes.characters.includes(id)))
const generationInProgress = computed(() => props.runs.some(({ state }) => state === 'working'))

function timecode(seconds: number) {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${(seconds % 60).toFixed(2).padStart(5, '0')}`
}

function beginEdit() {
  edit.value = { ...props.notes, characters: [...props.notes.characters], checks: [...props.notes.checks] }
  editing.value = true
}

function save() {
  if (edit.value) emit('save', edit.value, () => { editing.value = false })
}

function selectVersion(id: string) {
  emit('save', { ...props.notes, selectedVideoId: id })
}

</script>

<template>
  <article class="shot-card">
    <div class="shot-media">
      <div class="main-still">
        <img v-if="selectedStill.image" :src="selectedStill.image" alt="当前镜头画面" />
        <span v-else>画面不可用</span>
        <a-button class="preview-button" @click="emit('preview', 'source')">
          <template #icon><PlayCircleOutlined /></template>预览原镜头
        </a-button>
        <time>{{ timecode(selectedStill.atSeconds) }}</time>
      </div>
      <div v-if="shot.grid.length" class="grid-heading">
        <h3>镜头四宫格</h3>
        <a-button v-if="still !== undefined" type="link" size="small" @click="still = undefined">恢复主画面</a-button>
      </div>
      <div v-if="shot.grid.length" class="shot-grid">
        <button v-for="(frame, frameIndex) in shot.grid" :key="frameIndex" type="button"
          :aria-label="'查看采样画面 ' + (frameIndex + 1)" :aria-pressed="still === frameIndex" @click="still = frameIndex">
          <img v-if="frame.image" :src="frame.image" alt="" />
          <time>{{ timecode(frame.atSeconds) }}</time>
        </button>
      </div>
    </div>

    <div class="shot-content">
      <header class="shot-title">
        <h2>镜头 {{ String(index + 1).padStart(2, '0') }}</h2>
        <a-tag :color="notes.checks.length === checkOptions.length ? 'success' : undefined">{{ notes.checks.length }} / {{ checkOptions.length }} 项通过</a-tag>
        <span>{{ duration }}</span>
      </header>
      <a-tabs v-model:active-key="tab" size="small">
        <a-tab-pane key="description" tab="画面与声音">
          <dl>
            <dt>画面描述</dt><dd>{{ notes.description || '待补充' }}</dd>
            <dt v-if="shot.scene">场景</dt><dd v-if="shot.scene">{{ shot.scene }}</dd>
            <dt v-if="shot.roles">画面人物</dt><dd v-if="shot.roles">{{ shot.roles }}</dd>
            <dt>对白</dt><dd>{{ notes.dialogue || '待补充' }}</dd>
            <dt>环境音 / 配乐</dt><dd>{{ notes.sound || '待补充' }}</dd>
          </dl>
        </a-tab-pane>
        <a-tab-pane key="script" tab="剧本参考">
          <p class="script-copy">{{ script || '可在「剧本库」补充剧本文本。' }}</p>
        </a-tab-pane>
      </a-tabs>
      <footer class="shot-actions">
        <a-button size="small" @click="beginEdit">编辑镜头</a-button>
        <a-button size="small" type="primary" :disabled="!(notes.prompt.trim() || notes.description.trim()) || generationInProgress"
          @click="emit('generate', notes.prompt.trim() || notes.description.trim())">生成镜头视频</a-button>
        <a-button v-if="selectedVideo" size="small" @click="emit('preview', 'generated', selectedVideo.id)">播放采用版本</a-button>
      </footer>
    </div>

    <aside class="shot-inspector">
      <section><h3>画面提示词</h3><p>{{ notes.prompt || '待补充' }}</p></section>
      <section>
        <h3>一致性校验</h3>
        <a-checkbox-group :value="notes.checks" :options="checkOptions" :disabled="saving"
          @update:value="emit('save', { ...notes, checks: $event.map(String) })" />
      </section>
      <section>
        <h3>角色资产</h3>
        <p v-if="!linkedCharacters.length">在编辑镜头中关联角色。</p>
        <ul v-else><li v-for="character in linkedCharacters" :key="character.id">{{ character.name }}</li></ul>
      </section>
      <section>
        <h3>生成版本</h3>
        <p v-if="!runs.length">暂无视频版本</p>
        <ul v-else class="version-ceiling">
          <li v-for="(run, position) in runs" :key="run.id">
            <span>V{{ runs.length - position }} · {{ run.shot?.duration }} 秒 · {{ run.shot?.aspectRatio }}</span>
            <a-tag v-if="run.id === notes.selectedVideoId && run.state === 'done'" color="success">已采用</a-tag>
            <span v-else-if="run.state !== 'done'" class="muted">{{ run.state === 'working' ? '生成中' : '失败' }}</span>
            <div v-if="run.state === 'done'">
              <a-button type="link" size="small" @click="emit('preview', 'generated', run.id)">播放</a-button>
              <a-button v-if="run.id !== notes.selectedVideoId" type="link" size="small" :disabled="saving" @click="selectVersion(run.id)">采用</a-button>
            </div>
          </li>
        </ul>
      </section>
    </aside>

    <a-modal v-if="edit" v-model:open="editing" title="编辑镜头" ok-text="保存" cancel-text="取消" :confirm-loading="saving" @ok="save">
      <a-form layout="vertical">
        <a-form-item label="画面描述"><a-textarea v-model:value="edit.description" :rows="3" :maxlength="4000" /></a-form-item>
        <a-form-item label="画面提示词"><a-textarea v-model:value="edit.prompt" :rows="3" :maxlength="4000" /></a-form-item>
        <a-form-item label="对白"><a-textarea v-model:value="edit.dialogue" :rows="2" :maxlength="2000" /></a-form-item>
        <a-form-item label="环境音 / 配乐"><a-textarea v-model:value="edit.sound" :rows="2" :maxlength="2000" /></a-form-item>
        <a-form-item label="关联角色"><a-select v-model:value="edit.characters" mode="multiple" :options="characterOptions" /></a-form-item>
      </a-form>
    </a-modal>
  </article>
</template>

<style scoped>
.shot-card { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.08fr) minmax(0, .67fr); gap: var(--sp-4); padding: var(--sp-4); background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); }
.shot-media, .shot-content, .shot-inspector { min-width: 0; }
.main-still { position: relative; display: grid; place-items: center; aspect-ratio: 16 / 10; overflow: hidden; background: var(--media-background); border: 1px solid var(--line); border-radius: var(--radius-md); color: var(--on-media); }
.main-still img, .shot-grid img { display: block; width: 100%; height: 100%; min-height: 0; object-fit: contain; position: absolute; inset: 0; }
.preview-button { position: absolute; inset: auto auto var(--sp-2) var(--sp-2); }
.main-still time, .shot-grid time { position: absolute; inset: auto var(--sp-2) var(--sp-2) auto; padding: 2px var(--sp-1); background: var(--media-overlay); color: var(--on-media); border-radius: var(--radius-sm); font-family: var(--font-mono); font-size: 11px; }
.grid-heading { display: flex; align-items: center; justify-content: space-between; margin-top: 12px; min-height: 26px; }
.grid-heading h3 { margin: 0; }
.shot-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.shot-grid button { position: relative; display: block; aspect-ratio: 16 / 9; padding: 0; overflow: hidden; background: var(--media-background); border: 1px solid var(--line); border-radius: var(--radius-sm); cursor: pointer; }
.shot-grid button[aria-pressed=true] { border-color: var(--signal); }
.shot-title { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
h2 { margin: 0; font-size: 16px; }
h3 { margin: 0 0 6px; font-size: 12px; font-weight: 650; color: var(--ink-900); }
.shot-title > span:not(.ant-tag), .muted { color: var(--ink-500); font-size: 12px; }
dl { display: grid; gap: 4px; margin: 0; }
dt { color: var(--ink-500); font-size: 12px; }
dd { margin: 0 0 7px; }
dd, p, li { white-space: pre-wrap; overflow-wrap: anywhere; }
.script-copy { max-height: 340px; overflow: auto; }
.shot-actions { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 10px; }
.shot-inspector { padding-inline-start: var(--sp-3); border-inline-start: 1px solid var(--line); }
.shot-inspector section + section { margin-top: var(--sp-3); padding-top: var(--sp-3); border-top: 1px solid var(--line); }
.shot-inspector p, .shot-inspector ul { margin: 0; color: var(--ink-500); font-size: 12px; }
.shot-inspector ul { padding: 0; list-style: none; }
.shot-inspector :deep(.ant-checkbox-group) { display: grid; gap: 4px; }
.shot-inspector :deep(.ant-checkbox-wrapper) { font-size: 12px; }
.version-ceiling { max-height: 200px; overflow: auto; }
.version-ceiling li + li { margin-top: 8px; }
.version-ceiling .ant-btn { padding-inline: 0; margin-inline-end: 8px; }
.version-ceiling .ant-tag { margin-inline: 5px 0; }
@container (max-width: 800px) {
  .shot-card { grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr); }
  .shot-inspector { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-3); padding: var(--sp-3) 0 0; border-inline-start: 0; border-top: 1px solid var(--line); }
  .shot-inspector section + section { margin: 0; padding: 0; border: 0; }
}
@container (max-width: 510px) { .shot-card, .shot-inspector { grid-template-columns: minmax(0, 1fr); } }
</style>
