<script setup lang="ts">
import { Modal as AModal } from 'ant-design-vue'
import { ref } from 'vue'

const props = defineProps<{ saving: boolean }>()
const emit = defineEmits<{
  cancel: []
  save: [value: Uint8Array]
  failure: []
}>()

interface Point { x: number; y: number }

const canvas = ref<HTMLCanvasElement>()
const strokes = ref<Point[][]>([])
const exporting = ref(false)
let pointer: number | undefined
const width = 960
const height = 300

function draw(): void {
  const context = canvas.value?.getContext('2d')
  if (!context) return
  context.clearRect(0, 0, width, height)
  context.strokeStyle = '#1b242b'
  context.fillStyle = context.strokeStyle
  context.lineWidth = 5
  context.lineJoin = 'round'
  context.lineCap = 'round'
  for (const stroke of strokes.value) {
    const first = stroke[0]
    if (!first) continue
    context.beginPath()
    if (stroke.length === 1) {
      context.arc(first.x, first.y, 2.5, 0, 2 * Math.PI)
      context.fill()
      continue
    }
    context.moveTo(first.x, first.y)
    for (const point of stroke.slice(1)) context.lineTo(point.x, point.y)
    context.stroke()
  }
}

function point(event: PointerEvent): Point {
  const rect = (event.currentTarget as HTMLCanvasElement).getBoundingClientRect()
  return {
    x: Math.min(width - 3, Math.max(3, (event.clientX - rect.left) * width / rect.width)),
    y: Math.min(height - 3, Math.max(3, (event.clientY - rect.top) * height / rect.height)),
  }
}

function start(event: PointerEvent): void {
  if (props.saving || exporting.value || pointer !== undefined || event.button !== 0) return
  const target = event.currentTarget as HTMLCanvasElement
  target.setPointerCapture(event.pointerId)
  pointer = event.pointerId
  strokes.value.push([point(event)])
  draw()
}

function move(event: PointerEvent): void {
  if (pointer !== event.pointerId) return
  strokes.value.at(-1)?.push(point(event))
  draw()
}

function end(event: PointerEvent): void {
  if (pointer === event.pointerId) pointer = undefined
}

function undo(): void {
  pointer = undefined
  strokes.value.pop()
  draw()
}

function clear(): void {
  pointer = undefined
  strokes.value = []
  draw()
}

async function save(): Promise<void> {
  if (!canvas.value || !strokes.value.length || exporting.value || props.saving) return
  exporting.value = true
  try {
    const drawing = canvas.value
    let left = width
    let top = height
    let right = 0
    let bottom = 0
    for (const stroke of strokes.value) {
      for (const { x, y } of stroke) {
        left = Math.min(left, x)
        top = Math.min(top, y)
        right = Math.max(right, x)
        bottom = Math.max(bottom, y)
      }
    }
    left = Math.max(0, Math.floor(left) - 10)
    top = Math.max(0, Math.floor(top) - 10)
    const cropped = document.createElement('canvas')
    cropped.width = Math.min(width, Math.ceil(right) + 10) - left
    cropped.height = Math.min(height, Math.ceil(bottom) + 10) - top
    const context = cropped.getContext('2d')
    if (!context) throw new Error('Canvas unavailable')
    context.drawImage(drawing, -left, -top)
    const png = await new Promise<Blob>((resolve, reject) => {
      cropped.toBlob((blob) => blob ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png')
    })
    emit('save', new Uint8Array(await png.arrayBuffer()))
  } catch {
    emit('failure')
  } finally {
    exporting.value = false
  }
}

</script>

<template>
  <a-modal
    :open="true" title="手写签名" :width="660" :mask-closable="false"
    :closable="!saving && !exporting" :keyboard="!saving && !exporting" @cancel="emit('cancel')"
  >
    <p>在签名区内用鼠标、触控或数位笔签名。</p>
    <canvas
      ref="canvas" class="signature-canvas" :width="width" :height="height" aria-label="签名区"
      @pointerdown.prevent="start" @pointermove="move" @pointerup="end" @pointercancel="end" @lostpointercapture="end"
    />
    <template #footer>
      <a-space wrap>
        <a-button :disabled="saving || exporting || !strokes.length" @click="undo">撤销一笔</a-button>
        <a-button :disabled="saving || exporting || !strokes.length" @click="clear">清空</a-button>
        <a-button :disabled="saving || exporting" @click="emit('cancel')">取消</a-button>
        <a-button type="primary" :disabled="!strokes.length" :loading="saving || exporting" @click="save">确认签名</a-button>
      </a-space>
    </template>
  </a-modal>
</template>

<style scoped lang="scss">
.signature-canvas {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 5;
  box-sizing: content-box;
  outline: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: white;
  cursor: crosshair;
  touch-action: none;
}
</style>
