import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { BrowserWindow, nativeImage } from 'electron'
import { AlignmentType, Document, ImageRun, Packer, Paragraph, Table, TableCell, TableLayoutType, TableRow, TextRun, VerticalAlign, WidthType } from 'docx'
import type { ReportProfile } from '../../shared/settings'
import type { StoryFrame } from './material-media'

export interface MaterialFile { name: string; bytes: Buffer }

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character)
}

function imageUrl(image: Buffer): string {
  return 'data:image/png;base64,' + image.toString('base64')
}

async function capture(content: string, css: string, width: number, height: number, print = false) {
  const window = new BrowserWindow({
    show: false, width, height, useContentSize: true, paintWhenInitiallyHidden: true,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  })
  let directory: string | undefined
  try {
    const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
      <style>*{box-sizing:border-box}body{margin:0;color:#18232d;font-family:"Microsoft YaHei",sans-serif} ${css}</style>
      <body>${content}</body></html>`
    directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-material-'))
    const file = path.join(directory, 'preview.html')
    await writeFile(file, html)
    await window.loadFile(file)
    await window.webContents.executeJavaScript(`
      Promise.all(Array.from(document.images, img => img.decode()))
        .then(() => document.fonts.ready)
        .then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
    `)
    const image = await window.webContents.capturePage({ x: 0, y: 0, width, height }, { stayHidden: true })
    if (image.isEmpty()) throw new Error('无法生成本机预览图片')
    const pdf = print ? await window.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true }) : undefined
    return { image, pdf }
  } finally {
    window.destroy()
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
  }
}

function reportMark(url: string | null, label: string, box: { width: number; height: number }) {
  if (!url) return undefined
  const data = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64')
  const image = nativeImage.createFromBuffer(data)
  if (image.isEmpty()) throw new Error(`无法读取已保存的${label}，请在成本报表设置中重新保存`)
  const original = image.getSize()
  const scale = Math.min(box.width / original.width, box.height / original.height)
  const size = { width: Math.max(1, Math.round(original.width * scale)), height: Math.max(1, Math.round(original.height * scale)) }
  return {
    doc: new ImageRun({ type: 'png', data, transformation: size, altText: { title: label, name: label, description: label } }),
    html: `<img src="${imageUrl(data)}" width="${size.width}" height="${size.height}" alt="${label}">`,
  }
}

export async function costFiles(title: string, profile: ReportProfile, count: number, seconds: number, amount: string): Promise<MaterialFile[]> {
  const reportTitle = '成本配置比例情况报告'
  const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Shanghai' }).format(new Date())
  const minutes = Math.max(1, Math.round(seconds > 0 ? seconds / 60 : count * 3))
  const introduction = '本报告汇总下列微短剧的成片集数、总时长及投资估算。'
  const rows = [
    ['序号', '微短剧名称', '集数和总时长', '总投资额\n（估算）', '演员总片酬\n占比'],
    ['1', title, `${count}集，共${minutes}分钟`, `${amount}万元`, '未提供'],
  ] as const
  const widths = [670, 2220, 1840, 1788, 1788]
  const seal = reportMark(profile.seal, '印章', { width: 116, height: 116 })
  const signature = reportMark(profile.signature, '签名', { width: 174, height: 56 })
  const institution = `报审机构：${profile.subject || '未设置'}（盖章）`
  const signer = '法定代表人或总编辑：（签字）'
  const doc = new Document({
    creator: profile.subject, title: reportTitle,
    styles: { default: { document: { run: { font: 'SimSun', size: 24, color: '111111' }, paragraph: { spacing: { after: 180 } } } } },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, right: 1800, bottom: 1440, left: 1800 } } },
      children: [
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 520 }, children: [new TextRun({ text: reportTitle, bold: true, size: 36 })] }),
        new Paragraph(introduction),
        new Table({
          width: { size: 8306, type: WidthType.DXA }, columnWidths: widths, layout: TableLayoutType.FIXED,
          margins: { top: 130, bottom: 130, left: 80, right: 80 },
          rows: rows.map((row, index) => new TableRow({ children: row.map((value, column) => new TableCell({
            width: { size: widths[column]!, type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER,
            children: [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 0 },
              children: value.split('\n').map((text, line) => new TextRun({ text, break: line ? 1 : undefined, bold: index === 0, size: 22 })) })],
          })) })),
        }),
        new Paragraph({ spacing: { before: 380, after: 160 }, alignment: AlignmentType.RIGHT, children: [
          new TextRun(institution), ...(seal ? [new TextRun({ break: 1 }), seal.doc] : []),
        ] }),
        new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { after: 200 }, children: [
          new TextRun(signer), ...(signature ? [new TextRun({ break: 1 }), signature.doc] : []),
        ] }),
        new Paragraph({ text: date, alignment: AlignmentType.RIGHT }),
      ],
    }],
  })
  const content = `<main><h1>${reportTitle}</h1><p>${introduction}</p>
    <table><colgroup>${widths.map((width) => `<col style="width:${width / 8306 * 100}%">`).join('')}</colgroup>
      <thead><tr>${rows[0].map((value) => `<th>${value}</th>`).join('')}</tr></thead>
      <tbody><tr>${rows[1].map((value) => `<td>${escapeHtml(value)}</td>`).join('')}</tr></tbody>
    </table>
    <footer><div>${escapeHtml(institution)}${seal?.html ?? ''}</div><div>${signer}${signature?.html ?? ''}</div><div>${date}</div></footer>
    </main>`
  const preview = await capture(content, `
    @page{size:A4 portrait;margin:0}body{background:#fff;color:#111;font-family:SimSun,serif;font-size:16px}
    main{padding:94px 120px}h1{margin:0 0 32px;text-align:center;font-size:24px}
    p{line-height:1.55;margin:0 0 14px}table{width:100%;border-collapse:collapse;table-layout:fixed}
    td,th{border:1px solid #555;text-align:center;padding:9px 5px;overflow-wrap:anywhere;line-height:1.45;font-size:15px}th{white-space:pre-line}
    footer{display:grid;gap:12px;margin-top:26px;text-align:right;line-height:1.55;overflow-wrap:anywhere}footer img{display:block;margin-left:auto}
  `, 794, 1123, true)
  if (!preview.pdf) throw new Error('成本报表 PDF 导出失败')
  return [
    { name: '成本图.docx', bytes: await Packer.toBuffer(doc) },
    { name: '成本图.pdf', bytes: preview.pdf },
    { name: '成本图.png', bytes: preview.image.toPNG() },
  ]
}

export interface ShotAnalysis { description: string; scene?: string; roles?: string; prompt?: string }

function timecode(seconds: number): string {
  const hundredths = Math.round(seconds * 100)
  return [Math.floor(hundredths / 6000), Math.floor(hundredths / 100) % 60, hundredths % 100]
    .map((value) => String(value).padStart(2, '0')).join(':').replace(/:(\d\d)$/, '.$1')
}

export async function storyboardFiles(title: string, episode: string, frames: StoryFrame[], shots: ShotAnalysis[]): Promise<MaterialFile[]> {
  const frameImage = ({ at, png }: StoryFrame, label: string) => `<figure><img src="${imageUrl(png)}" alt="">
    <figcaption><span>${label}</span><time>${timecode(at)}</time></figcaption></figure>`
  const analysis = (label: string, value: string | undefined) => value
    ? `<section><h3>${label}</h3><p>${escapeHtml(value)}</p></section>` : ''
  const cards = frames.map((frame, index) => {
    const shot = shots[index]
    return `<article class="shot ${frame.grid?.length ? '' : 'legacy'}">
      <div class="media">
        ${frameImage(frame, '主画面')}
        ${frame.grid?.length ? `<h3>镜头四宫格</h3><div class="grid">${frame.grid.map((still, i) => frameImage(still, String(i + 1))).join('')}</div>` : ''}
      </div>
      <div class="description">
        <div class="shot-heading"><h2>镜头 ${String(index + 1).padStart(2, '0')}</h2>
          <time>${frame.begin === undefined || frame.end === undefined ? timecode(frame.at) : timecode(frame.begin) + ' — ' + timecode(frame.end)}</time>
        </div>
        ${analysis('画面描述', shot?.description)}
        ${analysis('场景', shot?.scene)}
        ${analysis('出场人物', shot?.roles)}
      </div>
      <aside>${analysis('画面提示词', shot?.prompt)}
        <section><h3>主画面取样</h3><time>${timecode(frame.at)}</time></section>
        ${frame.begin !== undefined && frame.end !== undefined
          ? `<section><h3>镜头时长</h3><p>${(frame.end - frame.begin).toFixed(2)} 秒</p></section>` : ''}
      </aside>
    </article>`
  }).join('')
  const height = 132 + frames.reduce((sum, frame) => sum + (frame.grid?.length ? 552 : 328), 0)
  const result = await capture(`<main><header><div><h1>${escapeHtml(title)}</h1><div class="episode">${escapeHtml(episode)}</div></div>
    <div class="summary"><strong>过程图</strong><span>${frames.length} 个镜头 · AI 画面分析</span></div></header>${cards}</main>`, `
    body{background:#161a22;color:#ecedf0}
    main{padding:20px 28px;width:1600px}header{height:76px;display:flex;align-items:center;justify-content:space-between;gap:24px;margin-bottom:16px}
    h1{margin:0;font-size:28px;line-height:1.2;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    .episode,.summary span{color:#aeb7c5;font-size:14px;margin-top:4px}.summary{white-space:nowrap;text-align:right}.summary strong,.summary span{display:block}.summary strong{color:#f5b68b;font-size:18px}
    .shot{display:grid;grid-template-columns:570px minmax(0,1fr) 285px;gap:24px;padding:16px;margin-bottom:16px;height:536px;
      border:1px solid #393f4e;border-radius:10px;background:#222833}.shot.legacy{height:312px}
    figure{margin:0;position:relative;overflow:hidden;border:1px solid #454f60;border-radius:6px;background:#0d1117}
    figure img{display:block;width:100%;height:284px;object-fit:contain}.legacy figure img{height:276px}
    figcaption{position:absolute;left:0;right:0;bottom:0;display:flex;justify-content:space-between;gap:12px;padding:5px 10px;
      color:#f3f3f4;font-size:13px;background:linear-gradient(transparent,rgba(0,0,0,.83))}
    .media h3{margin:10px 0 6px}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
    .grid img{height:86px}.grid figcaption{font-size:11px;padding:3px 7px}
    .shot-heading{display:flex;justify-content:space-between;align-items:baseline;gap:10px;padding:9px 0 14px;border-bottom:1px solid #424957}
    h2{margin:0;font-size:22px}.shot-heading time{color:#ffba8b;font-size:14px}time{font-variant-numeric:tabular-nums}
    h3{margin:0 0 6px;font-size:14px;color:#c7cfda}.description section,aside section{margin-top:15px}
    p{margin:0;color:#f1f2f5;font-size:15px;line-height:1.55;overflow-wrap:anywhere;white-space:pre-line;
      overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:10}
    .description section+section p{-webkit-line-clamp:3}aside{border-left:1px solid #424957;padding-left:18px}
    aside section:first-child{margin-top:10px}.legacy .description p,.legacy aside p{-webkit-line-clamp:4}
  `, 1600, height)
  const details = frames.map(({ at, begin, end, grid }, index) => ({
    atSeconds: at, beginSeconds: begin, endSeconds: end,
    gridSeconds: grid?.map((still) => still.at), ...shots[index],
  }))
  return [
    { name: '过程图.jpg', bytes: result.image.toJPEG(92) },
    { name: '分镜明细.json', bytes: Buffer.from(JSON.stringify({ title, episode, source: 'video_with_ai_analysis', frames: details }, null, 2)) },
  ]
}
