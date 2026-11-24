export interface ReportSeal {
  subject: string
  preview: string
  png: Uint8Array
}

const sealSize = 640

function seededRandom(text: string): () => number {
  let seed = 2166136261
  for (const character of text) seed = Math.imul(seed ^ (character.codePointAt(0) ?? 0), 16777619)
  return () => {
    seed += 1831565813
    let value = seed
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function distressInk(ctx: CanvasRenderingContext2D, subject: string): void {
  const random = seededRandom(subject + ':distress')
  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  for (let mark = 0; mark < 360; mark++) {
    const x = random() * sealSize
    const y = random() * sealSize
    const width = 1 + random() * 7
    const height = 0.7 + random() * 3.5
    ctx.globalAlpha = 0.12 + random() * 0.4
    ctx.translate(x, y)
    ctx.rotate((random() - 0.5) * 0.8)
    ctx.fillRect(-width / 2, -height / 2, width, height)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
  }
  for (let dot = 0; dot < 28; dot++) {
    ctx.globalAlpha = 0.12 + random() * 0.28
    ctx.beginPath()
    ctx.arc(random() * sealSize, random() * sealSize, 1 + random() * 4, 0, 2 * Math.PI)
    ctx.fill()
  }
  ctx.restore()
  ctx.globalAlpha = 1

  const texture = seededRandom(subject + ':color-noise')
  const density = 0.05 + seededRandom(subject + ':noise-ratio')() * 0.07
  const image = ctx.getImageData(0, 0, sealSize, sealSize)
  const pixels = image.data
  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3] ?? 0
    if (alpha === 0 || texture() >= density) continue
    const base = (texture() - 0.5) * 54
    const red = base + (texture() - 0.5) * 18
    const green = base + (texture() - 0.5) * 24
    const blue = base + (texture() - 0.5) * 20
    pixels[index] = (pixels[index] ?? 0) + red
    pixels[index + 1] = (pixels[index + 1] ?? 0) + green
    pixels[index + 2] = (pixels[index + 2] ?? 0) + blue
    pixels[index + 3] = Math.round(alpha * (0.72 + texture() * 0.22))
  }
  ctx.putImageData(image, 0, 0)
}

export function generateReportSeal(input: string): ReportSeal {
  const subject = input.trim()
  const chars = Array.from(subject)
  if (chars.length < 2 || chars.length > 30) throw new Error('请先填写 2 至 30 字的制作主体')

  const canvas = document.createElement('canvas')
  const center = sealSize / 2
  canvas.width = sealSize
  canvas.height = sealSize
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('印章生成失败，请重试')

  ctx.clearRect(0, 0, sealSize, sealSize)
  ctx.strokeStyle = '#AF1414'
  ctx.fillStyle = ctx.strokeStyle
  ctx.globalAlpha = 0.92
  ctx.lineWidth = 18
  ctx.beginPath()
  ctx.arc(center, center, 286, 0, 2 * Math.PI)
  ctx.stroke()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  const fontSize = Math.min(88, Math.max(38, Math.floor(1000 / chars.length)))
  ctx.font = `700 ${fontSize}px "SimSun", "Microsoft YaHei", serif`
  const textRadius = 225
  const start = Math.PI * 0.9
  const end = Math.PI * 2.1
  const step = (end - start) / (chars.length - 1)
  chars.forEach((character, index) => {
    const angle = start + step * index
    ctx.save()
    ctx.translate(center + Math.cos(angle) * textRadius, center + Math.sin(angle) * textRadius)
    ctx.rotate(angle + Math.PI / 2)
    ctx.fillText(character, 0, 0)
    ctx.restore()
  })

  ctx.beginPath()
  for (let point = 0; point < 10; point++) {
    const radius = point % 2 === 0 ? 90 : 36
    const angle = -Math.PI / 2 + point * Math.PI / 5
    const x = center + Math.cos(angle) * radius
    const y = 316 + Math.sin(angle) * radius
    if (point === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.closePath()
  ctx.fill()
  distressInk(ctx, subject)

  const preview = canvas.toDataURL('image/png')
  const data = preview.split(',')[1]
  if (!data) throw new Error('印章生成失败，请重试')
  return { subject, preview, png: Uint8Array.from(atob(data), (character) => character.charCodeAt(0)) }
}
