import { computed, ref, watch } from 'vue'
import { metrics } from '../../../styles/theme'

const storageKey = 'drama-workbench.storyboard-rail-width'
const minimum = 160
const mainMinimum = 400
const dividerWidth = 8
const defaultWidth = metrics.sidebarWidth

export function useEpisodeRail() {
  const workspace = ref<HTMLDivElement>()
  const width = ref(0)
  const stored = Number(localStorage.getItem(storageKey))
  const preferred = ref(stored >= minimum && Number.isFinite(stored) ? stored : defaultWidth)
  const pending = ref<number>()
  const maximum = computed(() => width.value
    ? Math.max(minimum, width.value - mainMinimum - dividerWidth)
    : Math.max(defaultWidth, preferred.value))
  const railWidth = computed(() => Math.round(Math.min(maximum.value, Math.max(minimum, pending.value ?? preferred.value))))
  const dragging = computed(() => pending.value !== undefined)
  let pointer: { id: number; x: number; width: number } | undefined

  watch(workspace, (element, _, onCleanup) => {
    width.value = element?.clientWidth ?? 0
    if (!element) return
    const observer = new ResizeObserver(() => { width.value = element.clientWidth })
    observer.observe(element)
    onCleanup(() => {
      observer.disconnect()
      pointer = undefined
      pending.value = undefined
    })
  }, { flush: 'post' })

  function save(width: number) {
    preferred.value = width
    localStorage.setItem(storageKey, String(width))
  }

  function start(event: PointerEvent) {
    if (event.button !== 0 || pointer) return
    const target = event.currentTarget as HTMLElement
    target.focus({ preventScroll: true })
    target.setPointerCapture(event.pointerId)
    pointer = { id: event.pointerId, x: event.clientX, width: railWidth.value }
    pending.value = railWidth.value
    event.preventDefault()
  }

  function move(event: PointerEvent) {
    if (pointer?.id === event.pointerId) pending.value = pointer.width + event.clientX - pointer.x
  }

  function end(event: PointerEvent) {
    if (pointer?.id !== event.pointerId) return
    if (event.type === 'pointerup') move(event)
    if (railWidth.value !== pointer.width) save(railWidth.value)
    pointer = undefined
    pending.value = undefined
  }

  function resizeByKey(event: KeyboardEvent) {
    const step = event.shiftKey ? 48 : 16
    const widths: Record<string, number> = {
      ArrowLeft: railWidth.value - step,
      ArrowRight: railWidth.value + step,
      Home: minimum,
      End: maximum.value,
    }
    if (!Object.hasOwn(widths, event.key)) return
    event.preventDefault()
    save(Math.round(Math.min(maximum.value, Math.max(minimum, widths[event.key]!))))
  }

  return {
    workspace, railWidth, dragging, minimum, maximum, dividerWidth,
    start, move, end, resizeByKey, reset: () => save(defaultWidth),
  }
}
