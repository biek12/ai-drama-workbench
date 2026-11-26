import type { AssetPolishQuote, AssetPolishResult } from './personal-assets'

export const styleFields = [
  { key: 'medium', label: '表现媒介', limit: 80, placeholder: '如真人实拍、二维赛璐璐、三维动画' },
  { key: 'palette', label: '色彩', limit: 140, placeholder: '如低饱和墨绿与灰蓝，暖色只出现在高光' },
  { key: 'lighting', label: '布光', limit: 140, placeholder: '如窗边柔光，暗部保留层次' },
  { key: 'texture', label: '材质与质感', limit: 140, placeholder: '如真实织物纹理、轻微胶片颗粒' },
  { key: 'cinematography', label: '摄影与构图', limit: 140, placeholder: '如自然透视，主体与背景有清晰纵深' },
  { key: 'motion', label: '动态质感', limit: 140, placeholder: '如自然惯性与重量感，动作衔接平顺' },
  { key: 'direction', label: '补充视觉要求', limit: 320, placeholder: '补充整剧通用的视觉要求，可使用 AI 润色' },
] as const

export type StyleField = typeof styleFields[number]['key']
export type StyleDraft = { name: string } & Record<StyleField, string>
export interface StyleVersion { id: string; version: number }
export type StylePreset = StyleDraft & StyleVersion & { source: 'system' | 'personal' }

export function emptyStyleDraft(): StyleDraft {
  return { name: '', medium: '', palette: '', lighting: '', texture: '', cinematography: '', motion: '', direction: '' }
}

function systemStyle(id: string, draft: StyleDraft): StylePreset {
  return { id, version: 1, source: 'system', ...draft }
}

export const sourceStyle = systemStyle('source', { ...emptyStyleDraft(), name: '跟随原剧', medium: '沿用原剧或分镜描述确定的表现媒介',
  palette: '沿用原有色彩体系', lighting: '延续原有光线方向和明暗关系', texture: '保持原有时代与材质质感',
  cinematography: '延续原剧的摄影语言与空间关系', motion: '保持与原剧媒介相符的动作质感' })

export const systemStyles = [
  sourceStyle,
  systemStyle('period', { name: '古装写实', medium: '古装真人实拍', palette: '青黛、赭色和暖木色，肤色自然',
    lighting: '窗格漫射光和暖色烛光，暗部保留层次', texture: '织物经纬、木石和金属饰物真实可辨',
    cinematography: '自然透视，利用门窗建立前后景和纵深', motion: '举止有重量，衣袖随动作惯性回落', direction: '布景与道具的视觉质感符合镜头设定的年代' }),
  systemStyle('urban', { name: '都市写实', medium: '都市真人实拍', palette: '中性色为主，保留真实肤色和环境色',
    lighting: '窗光和实景灯支撑光线方向，明暗过渡自然', texture: '自然肤质、织物、玻璃与金属反光',
    cinematography: '接近人眼的自然透视，人物与环境关系清楚', motion: '步态与手势自然，表情变化细微', direction: '' }),
  systemStyle('thriller', { name: '悬疑电影', medium: '真人实拍电影质感', palette: '低饱和蓝灰，局部暖色光源形成对照',
    lighting: '方向明确的侧光与轮廓光，阴影中保留可辨细节', texture: '细微胶片颗粒，玻璃与潮湿表面的反光克制',
    cinematography: '利用遮挡形成前景，画面留出纵深与负空间', motion: '动作过渡克制，保持真实惯性', direction: '' }),
  systemStyle('animation', { name: '三维动画', medium: '风格化三维动画', palette: '统一场景主色和局部强调色',
    lighting: '柔和主光和轮廓光，保留体积层次', texture: '材质粗糙度可辨，布料与硬质表面清晰区分',
    cinematography: '清晰的轮廓剪影和分层空间', motion: '预备、发力与回落阶段清楚，动作流畅且有重量', direction: '角色造型在连续镜头中保持一致' }),
  systemStyle('anime', { name: '二维动漫', medium: '二维手绘赛璐璐动画', palette: '整洁纯色块，明暗层级通过色块区分',
    lighting: '明确的明暗交界线，局部可用柔和环境光', texture: '线稿干净，手绘背景保留细节',
    cinematography: '前中后景层次明确，人物轮廓清晰', motion: '关键姿势清晰，保持二维动画的节奏与连续绘制质感', direction: '统一线条粗细、人物设定与服装轮廓' }),
]

export function validateStyleDraft(input: StyleDraft, requireDirection = true): StyleDraft {
  const draft = emptyStyleDraft()
  for (const { key, label, limit } of [{ key: 'name', label: '风格名称', limit: 60 } as const, ...styleFields]) {
    const value = input?.[key]
    if (typeof value !== 'string' || Array.from(value.trim()).length > limit) throw new Error(`${label}须在 ${limit} 字以内`)
    draft[key] = value.trim()
  }
  if (!draft.name) throw new Error('请填写风格名称')
  if (requireDirection && !styleFields.some(({ key }) => draft[key])) throw new Error('请填写至少一项风格设定')
  return draft
}

export function visualStyleDirection(style: StyleDraft, mode: 'image' | 'video'): string {
  return styleFields.flatMap(({ key, label }) => style[key] && (mode === 'video' || key !== 'motion') ? [`${label}：${style[key]}`] : []).join('\n')
}

export function composeVisualPrompt(content: string, style: StylePreset, mode: 'image' | 'video', reference = ''): string {
  const look = visualStyleDirection(style, mode)
  const styleBlock = look ? `\n\n视觉风格（保持镜头指定的角色、服装、场景、动作和对白）：\n${look}` : ''
  const referenceBlock = reference ? `\n${reference}` : ''
  const room = 4000 - Array.from(styleBlock + referenceBlock).length
  const boundedContent = Array.from(content.trim()).slice(0, room).join('').trimEnd()
  return `${boundedContent}${referenceBlock}${styleBlock}`.trim()
}

export interface StyleOperations {
  'controller/styles/list': [undefined, StylePreset[]]
  'controller/styles/save': [{ draft: StyleDraft; existing?: StyleVersion }, StylePreset]
  'controller/styles/remove': [StyleVersion, true]
  'controller/styles/quotePolish': [StyleDraft, AssetPolishQuote]
  'controller/styles/polish': [AssetPolishQuote, AssetPolishResult]
  'controller/styles/discardPolish': [AssetPolishQuote, true]
}
