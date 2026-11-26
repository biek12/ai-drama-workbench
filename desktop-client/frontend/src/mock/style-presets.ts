import type { AssetPolishQuote } from '../../../shared/personal-assets'
import { systemStyles, validateStyleDraft, type StyleDraft, type StyleOperations, type StylePreset, type StyleVersion } from '../../../shared/style-presets'

const storageKey = 'preview-style-presets'
const personalStyles = (): StylePreset[] => JSON.parse(localStorage.getItem(storageKey) ?? '[]') as StylePreset[]
const quotes = new Map<string, StyleDraft>()

export const listPreviewStyles = () => [...systemStyles, ...personalStyles()]

export function resolvePreviewStyle({ id, version }: StyleVersion) {
  const preset = listPreviewStyles().find((item) => item.id === id && item.version === version)
  if (!preset) throw new Error('风格已修改或移除，请重新选择')
  return preset
}

export function savePreviewStyle({ draft, existing }: StyleOperations['controller/styles/save'][0]): StylePreset {
  const clean = validateStyleDraft(draft)
  const current = existing && resolvePreviewStyle(existing)
  if (current?.source === 'system') throw new Error('可复制系统预设后再编辑')
  const preset: StylePreset = { ...clean, id: current?.id ?? crypto.randomUUID(), version: (current?.version ?? 0) + 1, source: 'personal' }
  localStorage.setItem(storageKey, JSON.stringify([...personalStyles().filter(({ id }) => id !== preset.id), preset]))
  return preset
}

export function removePreviewStyle(input: StyleVersion) {
  const preset = resolvePreviewStyle(input)
  if (preset.source === 'system') throw new Error('系统预设不可移除')
  localStorage.setItem(storageKey, JSON.stringify(personalStyles().filter(({ id }) => id !== preset.id)))
  return true
}

export function quotePreviewStyle(input: StyleDraft): AssetPolishQuote {
  const draft = validateStyleDraft(input, false)
  const quoteId = crypto.randomUUID()
  quotes.set(quoteId, draft)
  return { quoteId, taskId: crypto.randomUUID(), amount: 0, expiresAt: new Date(Date.now() + 300000).toISOString() }
}

export function polishPreviewStyle(quote: AssetPolishQuote) {
  const draft = quotes.get(quote.quoteId)
  if (!draft) return { state: 'failed', message: '润色报价已失效' }
  quotes.delete(quote.quoteId)
  return { state: 'succeeded', description: draft.direction || '保持统一的画面层次与色彩关系，保留主体材质和环境细节。' }
}

export function discardPreviewStyle(quote: AssetPolishQuote) {
  quotes.delete(quote.quoteId)
  return true
}
