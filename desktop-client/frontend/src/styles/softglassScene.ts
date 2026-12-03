/**
 * 柔光玻璃 · 背景自染数据源
 *
 * 从 docs/柔光玻璃Demo.html 的 SCENES / sceneToCss / paintSource /
 * dominantColor / sampleAt 逐字移植。唯一差异：
 *   1. base 由 Demo 的 #0c1214 改为主题 --paper（深色 #161d21 / 浅色 #eceef1），
 *      与 .app-shell 的实际底色一致，取色才准；
 *   2. sceneToCss 不追加 Demo 末尾的不透明 base linear-gradient——base 已由
 *      .app-shell 的 background: var(--paper) 提供。
 *
 * 本文件是「视觉 CSS」与「离屏 canvas 取色」的唯一同源数据源，禁止只改一侧。
 */

export type RGB = [number, number, number]

export interface SoftBlob {
  c: RGB
  x: number
  y: number
  r: number
  a: number
  /** 糖心斑：0% a → 38% a*.62 → 100% 0 三段 stop，不可简化为两段 */
  core?: boolean
}

export interface SoftScene {
  base: RGB
  blobs: SoftBlob[]
  grid?: { c: RGB; a: number; stepCss: number; stepCanvas: number }
  vignette?: { c: RGB; a: number; x: number; y: number; rx: number; ry: number }
}

/** 柔光玻璃四档场景：深色 / 浅色 / 彩色 / 壁纸（与 docs/柔光玻璃Demo.html 同源）。 */
export const softScenes = {
  dark: {
    base: [18, 25, 29], // --paper #12191d
    blobs: [
      { c: [92, 156, 172], x: 0.06, y: 0, r: 0.54, a: 0.72, core: true },
      { c: [118, 116, 182], x: 0.95, y: 0.05, r: 0.48, a: 0.62, core: true },
      { c: [84, 156, 128], x: 0.86, y: 1.02, r: 0.56, a: 0.54, core: true },
      { c: [122, 94, 132], x: 0.36, y: 0.64, r: 0.4, a: 0.3, core: true },
    ],
  },
  light: {
    base: [236, 238, 241], // --paper #eceef1
    blobs: [
      { c: [255, 255, 255], x: 0.1, y: 0, r: 0.7, a: 0.88 },
      { c: [205, 216, 230], x: 0.92, y: 0.08, r: 0.62, a: 0.38 },
      { c: [216, 226, 234], x: 0.86, y: 1, r: 0.72, a: 0.34 },
    ],
  },
  color: {
    base: [42, 44, 50], // --paper #2a2c32
    blobs: [
      { c: [184, 85, 66], x: 0.16, y: 0.18, r: 0.68, a: 0.82 },
      { c: [61, 124, 120], x: 0.84, y: 0.26, r: 0.7, a: 0.8 },
      { c: [107, 91, 138], x: 0.56, y: 0.94, r: 0.74, a: 0.74 },
    ],
  },
  wallpaper: {
    base: [26, 34, 44], // --paper #1a222c
    blobs: [
      { c: [72, 126, 138], x: 0.1, y: 0.1, r: 0.56, a: 0.58 },
      { c: [128, 88, 132], x: 0.9, y: 0.16, r: 0.6, a: 0.5 },
      { c: [66, 104, 86], x: 0.72, y: 0.92, r: 0.62, a: 0.44 },
    ],
    grid: { c: [255, 255, 255], a: 0.05, stepCss: 48, stepCanvas: 6 },
    vignette: { c: [8, 12, 16], a: 0.58, x: 0.5, y: 0.46, rx: 0.78, ry: 0.7 },
  },
} satisfies Record<string, SoftScene>

export type SoftSceneKey = keyof typeof softScenes

export function rgba(c: RGB, a: number): string {
  return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'
}

/**
 * 生成 --shell-light：数组按「底 → 顶」构建后 reverse() 输出（顶斑在前）。
 * core 斑 stops 为 a 0% / a*.62 38% / 0 100%；非 core 为 a 0% / 0 100%。
 */
export function sceneToCss(scene: SoftScene): string {
  const layers: string[] = []
  scene.blobs.forEach((b) => {
    const stops = b.core
      ? rgba(b.c, b.a) + ' 0%, ' + rgba(b.c, b.a * 0.62) + ' 38%, ' + rgba(b.c, 0) + ' 100%'
      : rgba(b.c, b.a) + ' 0%, ' + rgba(b.c, 0) + ' 100%'
    layers.push(
      'radial-gradient(ellipse ' + (b.r * 100).toFixed(0) + '% ' + (b.r * 100).toFixed(0) + '% at ' +
      (b.x * 100).toFixed(0) + '% ' + (b.y * 100).toFixed(0) + '%, ' + stops + ')'
    )
  })
  if (scene.grid) {
    const g = scene.grid
    layers.push('repeating-linear-gradient(0deg, ' + rgba(g.c, g.a) + ' 0 1px, transparent 1px ' + g.stepCss + 'px)')
    layers.push('repeating-linear-gradient(90deg, ' + rgba(g.c, g.a) + ' 0 1px, transparent 1px ' + g.stepCss + 'px)')
  }
  if (scene.vignette) {
    const v = scene.vignette
    layers.push(
      'radial-gradient(ellipse ' + (v.rx * 100).toFixed(0) + '% ' + (v.ry * 100).toFixed(0) + '% at ' +
      (v.x * 100).toFixed(0) + '% ' + (v.y * 100).toFixed(0) + '%, ' +
      rgba(v.c, v.a) + ' 0%, ' + rgba(v.c, 0) + ' 100%)'
    )
  }
  return layers.reverse().join(', ')
}

/** 绘制 96×54 离屏画布，与 sceneToCss 同构（blob 用 translate + scale + 径向渐变）。 */
export function paintSource(ctx: CanvasRenderingContext2D, scene: SoftScene): void {
  const W = ctx.canvas.width
  const H = ctx.canvas.height
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, W, H)
  ctx.fillStyle = rgba(scene.base, 1)
  ctx.fillRect(0, 0, W, H)
  scene.blobs.forEach((b) => {
    ctx.save()
    ctx.translate(b.x * W, b.y * H)
    ctx.scale(W * b.r, H * b.r)
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    gradient.addColorStop(0, rgba(b.c, b.a))
    if (b.core) gradient.addColorStop(0.38, rgba(b.c, b.a * 0.62))
    gradient.addColorStop(1, rgba(b.c, 0))
    ctx.fillStyle = gradient
    ctx.fillRect(-2, -2, 4, 4)
    ctx.restore()
  })
  if (scene.grid) {
    const g = scene.grid
    ctx.strokeStyle = rgba(g.c, g.a)
    ctx.lineWidth = 0.5
    ctx.beginPath()
    for (let x = 0; x <= W; x += g.stepCanvas) { ctx.moveTo(x + 0.25, 0); ctx.lineTo(x + 0.25, H) }
    for (let y = 0; y <= H; y += g.stepCanvas) { ctx.moveTo(0, y + 0.25); ctx.lineTo(W, y + 0.25) }
    ctx.stroke()
  }
  if (scene.vignette) {
    const v = scene.vignette
    ctx.save()
    ctx.translate(v.x * W, v.y * H)
    ctx.scale(W * v.rx, H * v.ry)
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    gradient.addColorStop(0, rgba(v.c, v.a))
    gradient.addColorStop(1, rgba(v.c, 0))
    ctx.fillStyle = gradient
    ctx.fillRect(-2, -2, 4, 4)
    ctx.restore()
  }
}

/** 直方图桶量化：每 4 像素采样、每通道 6 级、取 top3 桶平均；排除纯白高光。 */
export function dominantColor(imageData: ImageData): RGB {
  const d = imageData.data
  const step = 4
  const levels = 6
  const topN = 3
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>()
  for (let i = 0; i < d.length; i += step * 4) {
    const r = d[i] ?? 0
    const g = d[i + 1] ?? 0
    const b = d[i + 2] ?? 0
    const a = d[i + 3] ?? 0
    if (a < 200 || r > 246 || g > 246 || b > 246) continue
    const kr = Math.min(levels - 1, (r * levels) >> 8)
    const kg = Math.min(levels - 1, (g * levels) >> 8)
    const kb = Math.min(levels - 1, (b * levels) >> 8)
    const key = (kr * levels + kg) * levels + kb
    let entry = bins.get(key)
    if (!entry) {
      entry = { n: 0, r: 0, g: 0, b: 0 }
      bins.set(key, entry)
    }
    entry.n++
    entry.r += r
    entry.g += g
    entry.b += b
  }
  const top = Array.from(bins.values()).sort((a, b) => b.n - a.n).slice(0, topN)
  let n = 0
  let r = 0
  let g = 0
  let b = 0
  top.forEach((entry) => { n += entry.n; r += entry.r; g += entry.g; b += entry.b })
  if (!n) return [60, 80, 84]
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)]
}

/** 归一化坐标取单点像素。 */
export function sampleAt(ctx: CanvasRenderingContext2D, nx: number, ny: number): RGB {
  const W = ctx.canvas.width
  const H = ctx.canvas.height
  const x = Math.max(0, Math.min(W - 1, Math.round(nx * W)))
  const y = Math.max(0, Math.min(H - 1, Math.round(ny * H)))
  const d = ctx.getImageData(x, y, 1, 1).data
  return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0]
}
