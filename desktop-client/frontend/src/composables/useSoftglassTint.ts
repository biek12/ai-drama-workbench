/**
 * 柔光玻璃 · 自染取色管线（Phase 1 + Phase 2）
 *
 * - 离屏 canvas 单例（96×54, willReadFrequently），只在首次 / 主题切换重绘；
 * - 四个触发点统一走 scheduleRecalc（rAF 合并）；
 * - 取色只写 CSS 变量，不触碰任何业务逻辑；
 * - 光斑是独立 rAF，永不触发 recalc。
 *
 * 红线：SELF_DYE_SELECTOR 必须与 _glass.scss 的 $sg-card-selectors 同源，
 *      且必须排除 7 类豁免区域。
 */
import { nextTick, onMounted, onScopeDispose, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useAppearanceStore } from '../stores/appearance'
import {
  dominantColor,
  paintSource,
  sampleAt,
  sceneToCss,
  softScenes,
  type RGB,
  type SoftScene,
} from '../styles/softglassScene'

/** 卡片白名单——与 _glass.scss 的 $sg-card-selectors 逐项一致。 */
const CARD_SELECTORS = [
  '.ant-card',
  '.drama-library',
  '.pipeline-card',
  '.pipeline-output',
  '.project-card',
  '.shot-board',
  '.inspector',
  '.canvas-timeline',
  '.style-library',
  '.projects-empty',
  '.overview-card',
  '.activation-card',
] as const

/** 7 类豁免：①侧栏 chrome ②画布/时间轴/播放器绘制区 ③表格单元格与 sticky 表头
 *  ④媒体预览 ⑤状态标签 ⑥编辑中输入框 ⑦颜色选择器——两处同源，绝不采样。 */
const EXEMPT_SELECTORS = [
  '.sidebar', '.sidebar-nav', '.sidebar-link', '.sidebar-marker', '.sidebar-help',
  '.shot-source', '.pipeline-player', '.canvas-drawing-area', '.player-stage',
  '.ant-table-cell', '.ant-table-thead',
  '.media-preview', '.media-thumb', '.shot-media',
  '.ant-tag', '.status-tag', '.status-dot',
  '.ant-input', '.ant-input-affix-wrapper', '.ant-input-number', '.ant-select-selector',
  '.ant-color-picker', '.sg-color-picker', 'input[type="color"]',
] as const

const NOT_EXEMPT = ':not(' + EXEMPT_SELECTORS.join(', ') + ')'
export const SELF_DYE_SELECTOR = CARD_SELECTORS.map((selector) => selector + NOT_EXEMPT).join(', ')

const FALLBACK_TINT: RGB = [60, 80, 84]
const CANVAS_W = 96
const CANVAS_H = 54

interface RecalcOptions { animate?: boolean }
interface Spot { x: number; y: number; tx: number; ty: number; a: number; ta: number }

export function useSoftglassTint(): void {
  const appearance = useAppearanceStore()
  const route = useRoute()

  const root = document.documentElement
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const forcedColors = window.matchMedia('(forced-colors: active)')
  const hover = window.matchMedia('(hover: hover)')

  let ctx: CanvasRenderingContext2D | null = null
  let cachedTheme = ''
  let cachedDom: RGB = FALLBACK_TINT
  let cachedLuminance = 0
  let recalcRAF = 0
  let resizeRAF = 0
  let resizeTimer = 0
  let resizeActive = false
  let spotRAF = 0
  let activeSpot: Element | null = null
  let disposed = false

  const spots = new WeakMap<Element, Spot>()
  const marked = new Set<HTMLElement>()
  let bodyObserver: MutationObserver | null = null

  function isSoftglass(): boolean {
    return root.dataset.material === 'softglass' && !forcedColors.matches
  }

  function sceneOfTheme(): SoftScene {
    switch (appearance.resolved) {
      case 'softglass-dark': return softScenes.dark
      case 'softglass-color': return softScenes.color
      case 'softglass-wallpaper': return softScenes.wallpaper
      default: return softScenes.light
    }
  }

  function cleanupSoftglass(): void {
    root.classList.remove('is-tint-instant')
    root.style.removeProperty('--shell-light')
    root.style.removeProperty('--tint-r')
    root.style.removeProperty('--tint-g')
    root.style.removeProperty('--tint-b')
    root.style.removeProperty('--dye-alpha')
    root.style.removeProperty('--edge-alpha')
    root.style.removeProperty('--frost-opacity')
    cachedTheme = ''
    activeSpot = null
    marked.forEach((el) => {
      el.classList.remove('sg-surface')
      el.style.removeProperty('--tint-r')
      el.style.removeProperty('--tint-g')
      el.style.removeProperty('--tint-b')
      el.style.removeProperty('--mx-local')
      el.style.removeProperty('--my-local')
      el.style.removeProperty('--spot-alpha')
    })
    marked.clear()
  }

  /** 只在首次 / 主题切换重绘 canvas 并重算 dom；resize / 路由不进这里。 */
  function ensureScene(): void {
    if (cachedTheme === appearance.resolved && ctx) return
    cachedTheme = appearance.resolved
    const scene = sceneOfTheme()
    // 同源：视觉光晕由 JS 数据源生成，不写死在 CSS 里
    root.style.setProperty('--shell-light', sceneToCss(scene))
    if (!ctx) {
      const canvas = document.createElement('canvas')
      canvas.width = CANVAS_W
      canvas.height = CANVAS_H
      ctx = canvas.getContext('2d', { willReadFrequently: true })
    }
    if (!ctx) return
    try {
      paintSource(ctx, scene)
      cachedDom = dominantColor(ctx.getImageData(0, 0, CANVAS_W, CANVAS_H))
    } catch {
      cachedDom = FALLBACK_TINT
    }
    cachedLuminance = (0.2126 * cachedDom[0] + 0.7152 * cachedDom[1] + 0.0722 * cachedDom[2]) / 255
  }

  function setTint(rgb: RGB, target: HTMLElement = root): void {
    target.style.setProperty('--tint-r', String(rgb[0]))
    target.style.setProperty('--tint-g', String(rgb[1]))
    target.style.setProperty('--tint-b', String(rgb[2]))
  }

  /** 亮度防守三档，逐字移植 Demo applyDefense。 */
  function applyDefense(L: number): void {
    let dye: number
    let edge: number
    let frost: number
    if (L > 0.82) { dye = 0.10; edge = 0.05; frost = 0.09 }
    else if (L < 0.25) { dye = 0.24; edge = 0.16; frost = 0.06 }
    else { dye = 0.18; edge = 0.12; frost = 0.07 }
    // 仅深色主题加强染色（Darkroom 增强），其余档位保持终值
    if (appearance.resolved === 'softglass-dark') dye = Math.min(dye + 0.03, 0.32)
    dye = Math.min(dye, 0.32)
    root.style.setProperty('--dye-alpha', String(dye))
    root.style.setProperty('--edge-alpha', String(edge))
    root.style.setProperty('--frost-opacity', String(frost))
  }

  function markSurface(el: HTMLElement): void {
    if (marked.has(el)) return
    marked.add(el)
    el.classList.add('sg-surface')
  }

  /** 稳态重算：paintSource(缓存) → dom → root 防守 → 批量读 rect 后统一写逐卡染色。 */
  function recalc(options: RecalcOptions = {}): void {
    if (!isSoftglass()) return
    const animate = options.animate === true
    if (!animate) root.classList.add('is-tint-instant')
    else root.classList.remove('is-tint-instant')
    try {
      ensureScene()
      setTint(cachedDom)
      applyDefense(cachedLuminance)
      const elements = Array.from(document.querySelectorAll<HTMLElement>(SELF_DYE_SELECTOR))
      // 先批量读，再统一写——避免读写交错触发强制同步布局
      const rects = elements.map((el) => el.getBoundingClientRect())
      const vw = Math.max(1, window.innerWidth)
      const vh = Math.max(1, window.innerHeight)
      elements.forEach((el, index) => {
        const rect = rects[index]
        if (!rect || rect.width === 0 || rect.height === 0) return
        markSurface(el)
        const nx = (rect.left + rect.width / 2) / vw
        const ny = (rect.top + rect.height / 2) / vh
        setTint(ctx ? sampleAt(ctx, nx, ny) : cachedDom, el)
      })
    } catch {
      setTint(FALLBACK_TINT)
    } finally {
      if (!animate) requestAnimationFrame(() => root.classList.remove('is-tint-instant'))
    }
  }

  /** 所有入口统一走这里：rAF 合并同帧多次请求。 */
  function scheduleRecalc(options: RecalcOptions = {}): void {
    if (disposed) return
    if (recalcRAF) cancelAnimationFrame(recalcRAF)
    recalcRAF = requestAnimationFrame(() => {
      recalcRAF = 0
      recalc(options)
    })
  }

  /* ---------------- 光斑：独立 rAF，只写变量，永不 recalc ---------------- */

  function spotsEnabled(): boolean {
    return isSoftglass() && hover.matches && !reduceMotion.matches &&
      root.dataset.quality !== 'low' && !resizeActive
  }

  function spotOf(el: Element): Spot {
    let spot = spots.get(el)
    if (!spot) {
      const host = el as HTMLElement
      spot = {
        x: host.clientWidth / 2, y: host.clientHeight * 0.3,
        tx: host.clientWidth / 2, ty: host.clientHeight * 0.3, a: 0, ta: 0,
      }
      spots.set(el, spot)
    }
    return spot
  }

  function tickSpots(): void {
    spotRAF = 0
    let moving = false
    document.querySelectorAll<HTMLElement>('.sg-surface').forEach((el) => {
      const spot = spotOf(el)
      const dx = spot.tx - spot.x
      const dy = spot.ty - spot.y
      const da = spot.ta - spot.a
      if (Math.abs(dx) < 0.3 && Math.abs(dy) < 0.3 && Math.abs(da) < 0.008) {
        spot.x = spot.tx; spot.y = spot.ty; spot.a = spot.ta
      } else {
        spot.x += dx * 0.15
        spot.y += dy * 0.15
        spot.a += da * 0.18
        moving = true
      }
      el.style.setProperty('--mx-local', spot.x.toFixed(1) + 'px')
      el.style.setProperty('--my-local', spot.y.toFixed(1) + 'px')
      el.style.setProperty('--spot-alpha', spot.a.toFixed(3))
    })
    if (moving) startSpots()
  }

  function startSpots(): void {
    if (disposed || !spotsEnabled() || spotRAF) return
    spotRAF = requestAnimationFrame(tickSpots)
  }

  function stopSpots(): void {
    if (spotRAF) cancelAnimationFrame(spotRAF)
    spotRAF = 0
  }

  function onPointerMove(event: PointerEvent): void {
    if (event.pointerType === 'touch' || !spotsEnabled()) return
    const target = event.target
    if (!(target instanceof Element)) return
    const el = target.closest<HTMLElement>(SELF_DYE_SELECTOR)
    if (!el) {
      if (activeSpot) {
        spotOf(activeSpot).ta = 0
        activeSpot = null
        startSpots()
      }
      return
    }
    markSurface(el)
    const rect = el.getBoundingClientRect()
    const spot = spotOf(el)
    if (activeSpot !== el) {
      if (activeSpot) spotOf(activeSpot).ta = 0
      activeSpot = el
      spot.x = event.clientX - rect.left
      spot.y = event.clientY - rect.top
    }
    spot.tx = event.clientX - rect.left
    spot.ty = event.clientY - rect.top
    spot.ta = 1
    startSpots()
  }

  function onPointerLeaveWindow(): void {
    if (activeSpot) {
      spotOf(activeSpot).ta = 0
      activeSpot = null
      startSpots()
    }
  }

  /* ---------------- 四触发点 ---------------- */

  // ① 模块/setup 阶段同步注入初值——防 FOUC，纯计算不依赖 DOM 布局
  if (isSoftglass()) {
    try {
      ensureScene()
      setTint(cachedDom)
      applyDefense(cachedLuminance)
    } catch {
      setTint(FALLBACK_TINT)
    }
  }

  // ② 主题切换：区分触发源。离开 softglass 时立即清理根变量与 .sg-surface 残留。
  watch(() => appearance.resolved, (nextTheme, prevTheme) => {
    stopSpots()
    if (!isSoftglass()) {
      cleanupSoftglass()
      return
    }
    const animate = Boolean(prevTheme?.startsWith('softglass') && nextTheme.startsWith('softglass'))
    void nextTick(() => scheduleRecalc({ animate }))
  }, { flush: 'post' })

  // ③ resize：rAF 节流 + 150ms 尾沿 debounce；拖拽期暂停逐卡采样与光斑
  function onResize(): void {
    if (!isSoftglass()) return
    if (resizeRAF) cancelAnimationFrame(resizeRAF)
    resizeRAF = requestAnimationFrame(() => {
      resizeRAF = 0
      resizeActive = true
      root.classList.add('is-tint-instant')
      stopSpots()
      // 拖拽期只保留全局主色，不做逐卡 getBoundingClientRect 采样
      try {
        setTint(cachedDom)
        applyDefense(cachedLuminance)
      } catch { setTint(FALLBACK_TINT) }
    })
    if (resizeTimer) window.clearTimeout(resizeTimer)
    resizeTimer = window.setTimeout(() => {
      resizeTimer = 0
      resizeActive = false
      scheduleRecalc({ animate: false })
      startSpots()
    }, 150)
  }

  // ④ 路由切换与动态挂载卡片：监听真实 route.path + 轻量 MutationObserver 捕获异步渲染的卡片
  watch(() => route.path, () => {
    if (!isSoftglass()) return
    void nextTick(() => scheduleRecalc({ animate: false }))
  })

  function onForcedColorsChange(): void {
    if (!isSoftglass()) {
      stopSpots()
      cleanupSoftglass()
    } else {
      scheduleRecalc({ animate: false })
      startSpots()
    }
  }

  function hasSelfDyeNode(node: Node): boolean {
    if (!(node instanceof Element)) return false
    return node.matches(SELF_DYE_SELECTOR) || node.querySelector(SELF_DYE_SELECTOR) !== null
  }

  onMounted(() => {
    // 首次挂载：瞬时稳态，禁首帧渐入
    if (isSoftglass()) scheduleRecalc({ animate: false })
    document.addEventListener('pointermove', onPointerMove, { passive: true })
    document.addEventListener('pointerleave', onPointerLeaveWindow)
    window.addEventListener('resize', onResize, { passive: true })
    forcedColors.addEventListener('change', onForcedColorsChange)
    const bodyEl = document.querySelector('.app-shell__body')
    if (bodyEl) {
      bodyObserver = new MutationObserver((mutations) => {
        if (!isSoftglass() || resizeActive) return
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (hasSelfDyeNode(node)) {
              scheduleRecalc({ animate: false })
              return
            }
          }
        }
      })
      bodyObserver.observe(bodyEl, { childList: true, subtree: true })
    }
    startSpots()
  })

  onScopeDispose(() => {
    disposed = true
    if (recalcRAF) cancelAnimationFrame(recalcRAF)
    if (resizeRAF) cancelAnimationFrame(resizeRAF)
    if (resizeTimer) window.clearTimeout(resizeTimer)
    stopSpots()
    bodyObserver?.disconnect()
    bodyObserver = null
    cleanupSoftglass()
    document.removeEventListener('pointermove', onPointerMove)
    document.removeEventListener('pointerleave', onPointerLeaveWindow)
    window.removeEventListener('resize', onResize)
    forcedColors.removeEventListener('change', onForcedColorsChange)
  })
}
