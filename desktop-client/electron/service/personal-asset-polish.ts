import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { AssetPolishQuote, AssetPolishResult } from '../../shared/personal-assets'
import { validateStyleDraft, visualStyleDirection, type StyleDraft } from '../../shared/style-presets'
import { CloudError } from './cloud'
import { createMaterialQuote, discardMaterialQuote, readMaterialJob, submitMaterialQuote } from './material-cloud'
import { assetLicense, assetText } from './personal-asset-store'
import { cloudId } from './production-cloud'

export function quoteStylePolish(license: string, input: StyleDraft): Promise<AssetPolishQuote> {
  const draft = validateStyleDraft(input, false)
  return createMaterialQuote('asset_polish', '风格提示词润色', 1, [], {
    kind: 'style', name: draft.name, description: visualStyleDirection(draft, 'video'),
  }, license)
}

function requirePolishQuote(quote: AssetPolishQuote) {
  if (!quote || !cloudId.test(quote.taskId) || !cloudId.test(quote.quoteId)) throw new Error('资产润色报价无效')
}

export async function polishAsset(license: string, quote: AssetPolishQuote): Promise<AssetPolishResult> {
  requirePolishQuote(quote)
  // Reuse the same idempotency key when the user resumes checking an in-flight request.
  let jobId: string
  try {
    jobId = await submitMaterialQuote(quote, quote.quoteId, license)
  } catch (error) {
    if (error instanceof CloudError && error.code === 'QUOTE_CHANGED') return { state: 'failed', message: error.message }
    throw error
  }
  const deadline = Date.now() + 35_000
  do {
    const result = await readMaterialJob(jobId, true, 32768, license)
    if (assetLicense() !== license) throw new Error('激活账号已切换，请使用原账号查询原作业')
    if (result.state === 'succeeded' && result.artifact) {
      const body = new TextDecoder('utf-8', { fatal: true }).decode(result.artifact)
      const data = JSON.parse(body) as { description?: unknown } | null
      return { state: 'succeeded', description: assetText(data?.description, '润色结果', 2000) }
    }
    if (result.state === 'failed' || result.state === 'canceled') return { state: 'failed' }
    await delay(2000)
  } while (Date.now() < deadline)
  return { state: 'working' }
}

export async function discardAssetPolish(license: string, quote: AssetPolishQuote): Promise<true> {
  requirePolishQuote(quote)
  await discardMaterialQuote(quote, randomUUID(), license, '已取消资产设定润色报价')
  return true
}
