import { assetBindingKey, assetSummary } from '../../../shared/personal-assets'
import type { AssetBindingChange, AssetDetail, AssetDraft, AssetImageSlot, AssetKind, AssetPolishQuote, AssetPolishResult, AssetVersion, ProjectAssetBinding } from '../../../shared/personal-assets'

const key = 'preview-personal-assets'
const list = (): AssetDetail[] => JSON.parse(sessionStorage.getItem(key) ?? '[]') as AssetDetail[]
const save = (items: AssetDetail[]) => sessionStorage.setItem(key, JSON.stringify(items))
const bindingsKey = key + '-bindings'
const bindings = (): ProjectAssetBinding[] => JSON.parse(sessionStorage.getItem(bindingsKey) ?? '[]') as ProjectAssetBinding[]
const saveBindings = (items: ProjectAssetBinding[]) => sessionStorage.setItem(bindingsKey, JSON.stringify(items))
const sameVersion = (a: AssetVersion, b?: AssetVersion) => a.id === b?.id && a.version === b.version
const polishDrafts = new Map<string, AssetDraft>()
const sampleDescriptions: Record<AssetKind, string> = {
  person: '及肩黑发自然垂落，身穿灰色羊毛大衣，右手戴一枚银戒。',
  scene: '窄长街巷两侧是红砖墙，路面铺着湿润的灰色石板，暖色壁灯照亮入口。',
  costume: '深灰色粗呢外套采用直筒剪裁，翻领宽阔，前襟缀有同色纽扣。',
  prop: '表面带磨痕的黄铜钥匙，带一个圆形挂孔。',
  face: '脸型偏圆，眉形平直，眼尾微扬，发际线自然。',
}

export function quotePreviewPolish(draft: AssetDraft): AssetPolishQuote {
  const id = crypto.randomUUID()
  polishDrafts.set(id, draft)
  return { taskId: id, quoteId: id, amount: 0, expiresAt: new Date(Date.now() + 60_000).toISOString() }
}

export function polishPreviewAsset({ quoteId }: AssetPolishQuote): AssetPolishResult {
  const draft = polishDrafts.get(quoteId)
  if (!draft) return { state: 'failed' }
  polishDrafts.delete(quoteId)
  return { state: 'succeeded', description: sampleDescriptions[draft.kind] }
}

export function discardPreviewPolish({ quoteId }: AssetPolishQuote): true {
  polishDrafts.delete(quoteId)
  return true
}

export function previewAssets() {
  const latest = new Map<string, AssetDetail>()
  for (const asset of list()) if (!latest.has(asset.id)) latest.set(asset.id, asset)
  return { assets: [...latest.values()].map(assetSummary), jobs: [] }
}

export function previewAsset({ id, version }: { id: string; version?: number }) {
  const asset = list().find((item) => item.id === id && (version === undefined || item.version === version))
  if (!asset) throw new Error('未找到该资产')
  return asset
}

export function createPreviewAsset(draft: AssetDraft) {
  const asset: AssetDetail = { ...draft, id: crypto.randomUUID(), version: 1, views: [null, null, null], viewCount: 0, reviewed: false, updatedAt: new Date().toISOString() }
  save([asset, ...list()])
  return asset
}

export function editPreviewAsset(input: AssetVersion & Pick<AssetDraft, 'name' | 'description'>) {
  const current = requireLatest(input)
  const asset = { ...current, ...input, version: input.version + 1, updatedAt: new Date().toISOString() }
  save([asset, ...list()])
  return asset
}

function requireLatest(input: AssetVersion) {
  const asset = previewAsset({ id: input.id })
  if (asset.version !== input.version) throw new Error('资产已更新，请重新打开最新版本')
  return asset
}

export async function importPreviewImage(input: AssetVersion, slot: AssetImageSlot | 'sheet', file: File): Promise<AssetDetail> {
  if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 8 * 1024 * 1024) throw new Error('请选择 8 MB 以内的 PNG 或 JPEG 图片')
  const bitmap = await createImageBitmap(file)
  try {
    const current = requireLatest(input)
    const views = [...current.views]
    let portrait = current.portrait
    function crop(x: number, width: number) {
      const ratio = Math.min(1, 448 / Math.max(bitmap.height, width))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(width * ratio))
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio))
      canvas.getContext('2d')!.drawImage(bitmap, x, 0, width, bitmap.height, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/jpeg', 0.78)
    }
    if (slot === 'sheet') {
      if (bitmap.width < 360 || bitmap.height < 120 || bitmap.width <= bitmap.height) throw new Error('请选择可拆分的横向三联图，至少 360 × 120 像素')
      for (const index of [0, 1, 2]) {
        const x = Math.floor(bitmap.width * index / 3)
        views[index] = crop(x, Math.floor(bitmap.width * (index + 1) / 3) - x)
      }
    } else if (slot === 'portrait') portrait = crop(0, bitmap.width)
    else views[slot] = crop(0, bitmap.width)
    const asset: AssetDetail = { ...current, views, portrait, hasPortrait: Boolean(portrait), cover: portrait ?? views.find(Boolean) ?? undefined,
      viewCount: views.filter(Boolean).length, reviewed: false, version: current.version + 1, updatedAt: new Date().toISOString() }
    save([asset, ...list()])
    return asset
  } finally { bitmap.close() }
}

export function reviewPreviewAsset(input: AssetVersion) {
  const asset = { ...requireLatest(input), reviewed: true }
  if (asset.viewCount !== 3) throw new Error('请先补齐三张参考图')
  save([asset, ...list().filter((item) => !sameVersion(item, asset))])
  return asset
}

export const previewBindings = ({ dramaId }: { dramaId: string }) => bindings().filter((item) => item.dramaId === dramaId)
  .map((item) => ({ ...item, cover: previewAsset(item.asset).cover }))
export const previewUsage = ({ id }: { id: string }) => bindings().filter(({ asset }) => asset.id === id)

export function bindPreviewAsset(input: AssetBindingChange) {
  const asset = previewAsset(input)
  if (!asset.reviewed || asset.kind === 'face') throw new Error('请选择已核对三视图的可用资产')
  const roleName = asset.kind === 'person' ? input.roleName?.trim() : undefined
  if (asset.kind === 'person' && !roleName) throw new Error('请填写剧中角色名')
  const binding: ProjectAssetBinding = { dramaId: input.dramaId, name: asset.name, roleName, kind: asset.kind, asset: { id: asset.id, version: asset.version } }
  const items = bindings()
  const slot = assetBindingKey(binding)
  const current = items.find((item) => item.dramaId === binding.dramaId && assetBindingKey(item) === slot)
  if (current && !sameVersion(current.asset, binding.asset) && !sameVersion(current.asset, input.replaces) || !current && input.replaces) {
    throw new Error('绑定已有变化，请重新查看当前引用')
  }
  saveBindings([binding, ...items.filter((item) => item !== current)])
  return binding
}

export function unbindPreviewAsset(input: ProjectAssetBinding) {
  const items = bindings()
  const next = items.filter((binding) => !(binding.dramaId === input.dramaId && assetBindingKey(binding) === assetBindingKey(input) && sameVersion(binding.asset, input.asset)))
  if (next.length === items.length) return false
  saveBindings(next)
  return true
}
