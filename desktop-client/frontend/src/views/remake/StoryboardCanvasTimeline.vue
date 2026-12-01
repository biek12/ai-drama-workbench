<script setup lang="ts">
import { PauseCircleOutlined, PlayCircleOutlined } from '@ant-design/icons-vue'
import { computed, onUnmounted, ref, watch } from 'vue'
import type { CanvasShot } from '../../../../shared/storyboard-canvas'

const props = defineProps<{ shots: CanvasShot[] }>()
const emit = defineEmits<{ select: [id: string] }>()
const elapsed = ref(0)
const playing = ref(false)
const timeline = computed(() => {
  let total = 0
  const segments = props.shots.map((shot, index) => {
    const start = total
    const [minimum, maximum] = shot.source ? [0.001, 7200] : [1, 60]
    total += Math.max(minimum, Math.min(maximum, shot.duration || minimum))
    return { shot, index, start, end: total }
  })
  return { segments, total }
})
const current = computed(() => timeline.value.segments.find(({ end }) => elapsed.value < end) ?? timeline.value.segments.at(-1))
let frame = 0

function time(value: number) {
  const seconds = Math.floor(value)
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

function pause() {
  playing.value = false
  window.cancelAnimationFrame(frame)
}

function togglePlayback() {
  if (playing.value) {
    pause()
    return
  }
  if (!timeline.value.total) return
  if (elapsed.value >= timeline.value.total) elapsed.value = 0
  const start = performance.now() - elapsed.value * 1000
  playing.value = true
  const tick = (now: number) => {
    elapsed.value = Math.min((now - start) / 1000, timeline.value.total)
    if (elapsed.value >= timeline.value.total) pause()
    else frame = window.requestAnimationFrame(tick)
  }
  frame = window.requestAnimationFrame(tick)
}

function seek(value: number) {
  pause()
  elapsed.value = value
}

watch(timeline, ({ total }) => seek(Math.min(elapsed.value, total)))
onUnmounted(pause)
</script>

<template>
  <section class="canvas-timeline" aria-labelledby="timeline-title">
    <header>
      <h2 id="timeline-title">时间轴预览</h2>
      <div class="timeline-controls">
        <span>{{ time(elapsed) }} / {{ time(timeline.total) }}</span>
        <a-button size="small" :disabled="!timeline.total" @click="togglePlayback">
          <PauseCircleOutlined v-if="playing" /><PlayCircleOutlined v-else />
          {{ playing ? '暂停' : '播放预览' }}
        </a-button>
      </div>
    </header>
    <div v-if="current" class="timeline-preview">
      <span>镜头 {{ current.index + 1 }} · {{ current.shot.title || '未命名镜头' }}</span>
      <p>{{ current.shot.description || '暂无画面描述' }}</p>
      <strong v-if="current.shot.subtitle || current.shot.dialogue">{{ current.shot.subtitle || current.shot.dialogue }}</strong>
    </div>
    <p v-else class="timeline-empty">添加镜头后可预览顺序、时长和字幕。</p>
    <template v-if="timeline.total">
      <input class="timeline-seek" type="range" min="0" :max="timeline.total" step="0.1" :value="elapsed"
        aria-label="时间轴播放位置" @input="seek(Number(($event.target as HTMLInputElement).value))" />
      <div class="timeline-track">
        <button v-for="segment in timeline.segments" :key="segment.shot.id" type="button" :title="segment.shot.title"
          :style="{ flexGrow: segment.end - segment.start }" :aria-current="current?.shot.id === segment.shot.id ? 'step' : undefined"
          @click="seek(segment.start); emit('select', segment.shot.id)">
          {{ segment.index + 1 }} · {{ segment.shot.title || '未命名镜头' }}
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped lang="scss">
.canvas-timeline {
  padding: var(--sp-4);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
}
header, .timeline-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--sp-3);
}
h2 {
  margin: 0;
  font-size: 16px;
}
.timeline-controls span {
  font: 12px var(--font-mono);
  color: var(--ink-500);
}
.timeline-preview {
  min-height: 120px;
  margin-top: var(--sp-3);
  padding: var(--sp-4);
  border-radius: var(--radius-md);
  background: var(--media-background);
  color: var(--on-media);
  text-align: center;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.timeline-preview span {
  font-size: 12px;
  opacity: .82;
}
.timeline-preview p {
  margin: var(--sp-2) 0;
}
.timeline-preview strong {
  display: block;
  margin-top: var(--sp-3);
}
.timeline-empty {
  margin: var(--sp-3) 0 0;
  color: var(--ink-500);
}
.timeline-seek {
  display: block;
  width: 100%;
  margin: var(--sp-3) 0 var(--sp-2);
  accent-color: var(--primary-fill);
}
.timeline-track {
  display: flex;
  gap: var(--sp-1);
  overflow-x: auto;
  padding: 2px;
}
.timeline-track button {
  flex: 1 0 88px;
  min-width: 0;
  overflow: hidden;
  padding: var(--sp-1) var(--sp-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-alt);
  color: var(--ink-700);
  font: inherit;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.timeline-track button[aria-current] {
  background: var(--signal-soft);
  border-color: var(--signal);
  color: var(--ink-900);
}
</style>
