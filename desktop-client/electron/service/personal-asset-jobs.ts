import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { nativeImage } from 'electron'
import { assetKinds } from '../../shared/personal-assets'
import { sourceStyle, visualStyleDirection } from '../../shared/style-presets'
import type { AssetComposition, AssetDraft, AssetGeneration, AssetImageSlot, AssetOperations, AssetSourceSelection, AssetVersion } from '../../shared/personal-assets'
import { CloudError } from './cloud'
import { licensing } from './license-session'
import { createMaterialQuote, discardMaterialQuote, readMaterialJob, submitMaterialQuote } from './material-cloud'
import type { MaterialQuote } from './material-cloud'
import {
  assetDatabase, assetLicense, assetReferenceImage, assetReferenceSheet, assetText, forkAssetGeneration,
  readPersonalAsset, requireCurrentAsset, saveAssetViews, saveNewAssetViews, splitAssetViews, validAssetProject,
} from './personal-asset-store'
import type { AssetScope } from './personal-asset-store'
import { readMaterialFile } from './material-media'
import { resolveProjectSource } from './project-source-assets'
import { readPipelineProject } from './script-pipeline'

interface StoredJob extends AssetGeneration {
  quote: MaterialQuote
  requestId: string
  jobId?: string
  target?: AssetVersion
  composition?: { draft: AssetDraft; scope: AssetScope }
  cancelId?: string
}

const active = new Set<string>()
const quotingSources = new Set<string>()

function read(license: string, id: string): StoredJob {
  const row = assetDatabase().prepare('SELECT record FROM personal_asset_generation WHERE license_id = ? AND id = ?').get(license, id)
  if (typeof row?.record !== 'string') throw new Error('找不到该资产生成任务')
  return JSON.parse(row.record) as StoredJob
}

function save(license: string, job: StoredJob) {
  assetDatabase().prepare(`INSERT INTO personal_asset_generation VALUES (?, ?, ?)
    ON CONFLICT(license_id, id) DO UPDATE SET record = excluded.record`).run(license, job.id, JSON.stringify(job))
}

function describe(job: StoredJob): AssetGeneration {
  const { id, name, state, amount, expiresAt, error, result, mode, target, original, projectSource } = job
  return { id, name, state, amount, expiresAt, error, result, mode, target, original, projectSource }
}

export function listAssetJobs(license: string): AssetGeneration[] {
  return assetDatabase().prepare(`SELECT record FROM personal_asset_generation WHERE license_id = ?
    ORDER BY json_extract(record, '$.expiresAt') DESC`).all(license).map(({ record }) => describe(JSON.parse(String(record)) as StoredJob))
}

function composition(license: string, input: AssetComposition): { draft: AssetDraft; scope: AssetScope; images: Buffer[] } {
  const drama = validAssetProject(input.dramaId)
  const roleName = assetText(input.roleName, '剧中角色名', 80)
  const face = readPersonalAsset(license, input.face)
  const costume = readPersonalAsset(license, input.costume)
  const faceImage = assetReferenceImage(license, face)
  const costumeImage = assetReferenceImage(license, costume)
  if (face.kind !== 'face' || !faceImage) throw new Error('请选择已上传照片的人脸参考')
  if (costume.kind !== 'costume' || !costume.reviewed || !costumeImage) throw new Error('请选择已核对三视图的服饰')
  return {
    draft: { kind: 'person' as const, name: roleName, description: `${drama.outputTitle || drama.name} · ${roleName}，使用 ${face.name} 的人脸和 ${costume.name} 的服饰` },
    scope: { projectId: drama.id, roleName, sources: {
      face: { id: face.id, version: face.version, name: face.name },
      costume: { id: costume.id, version: costume.version, name: costume.name },
    } },
    images: [faceImage, costumeImage],
  }
}

async function originalPlan(license: string, input: AssetSourceSelection & { description?: string }) {
  const { canvasId, sourceId, stateId } = input
  const { source, canvas, root, identity } = resolveProjectSource(license, input)
  validAssetProject(canvas.dramaId)
  const images: Buffer[] = []
  for (const reference of source.originalReferences.slice(0, 2)) {
    const image = await readMaterialFile(path.join(root, reference.file), 8 * 1024 * 1024).catch(() => undefined)
    if (image && !nativeImage.createFromBuffer(image).isEmpty()) images.push(image)
  }
  const description = input.description === undefined ? source.description : assetText(input.description, '生成设定', 2000, true)
  if (source.kind === 'person' && !images.length && !source.profile?.appearance && (!description || description === source.description)) {
    throw new Error('请先填写人物外观')
  }
  const draft = { kind: source.kind, name: source.name, description }
  const scope: AssetScope = { projectId: canvas.dramaId, roleName: source.kind === 'person' ? source.name : undefined,
    originalSource: { canvasId, sourceId, stateId, episode: canvas.episode }, projectSource: identity && { id: identity.id, stateId,
      scope: source.state ? 'episode' : identity.scope, episode: canvas.episode, startMs: source.state?.startMs, endMs: source.state?.endMs } }
  return { draft, scope, images }
}

export async function quoteAssetGeneration(license: string, input: AssetOperations['controller/assets/quote'][0]) {
  if (!input || typeof input !== 'object') throw new Error('资产生成参数无效')
  if (!('original' in input)) return makeAssetQuote(license, input)
  const { sourceId, canvasId, stateId } = input.original ?? {}
  if (typeof sourceId !== 'string' || typeof canvasId !== 'string') throw new Error('原片引用无效')
  const { identity } = resolveProjectSource(license, input.original)
  const key = JSON.stringify([license, identity?.id ?? sourceId, stateId])
  const sourceIds = identity?.sourceIds ?? [sourceId]
  const existing = listAssetJobs(license).find((job) => job.original && job.original.stateId === stateId &&
    (identity && job.projectSource?.id === identity.id || sourceIds.includes(job.original.sourceId)) &&
    (job.state === 'working' || job.state === 'quoted' && Date.parse(job.expiresAt) > Date.now()))
  if (existing) return existing
  if (quotingSources.has(key)) throw new Error('正在获取报价')
  quotingSources.add(key)
  try { return await makeAssetQuote(license, input) }
  finally { quotingSources.delete(key) }
}

async function makeAssetQuote(license: string, input: AssetOperations['controller/assets/quote'][0]) {
  const composed = 'composition' in input
  const plan = composed ? composition(license, input.composition) : 'original' in input ? await originalPlan(license, input.original) : undefined
  const asset = 'asset' in input ? requireCurrentAsset(license, input.asset) : undefined
  const mode = 'asset' in input ? input.mode ?? 'views' : 'views'
  if (!['views', 'portrait'].includes(mode) || mode === 'portrait' && asset?.kind !== 'person') throw new Error('生成类型无效')
  const draft = plan?.draft ?? asset!
  const reference = asset && assetReferenceImage(license, asset)
  const images = plan?.images ?? (reference ? [reference] : [])
  if (!images.length && !draft.description.trim()) throw new Error('请先填写资产的外观与设定，或添加一张参考图')
  const type = assetKinds[draft.kind]
  const styling = 'original' in input && plan?.scope.projectId
    ? visualStyleDirection(readPipelineProject(plan.scope.projectId).stylePreset ?? sourceStyle, 'image') : ''
  const prompt = (mode === 'portrait' ? [
    '为短剧制作一张人物定妆照。单人正面全身，头到脚完整可见，面部、发型、服装、配饰清晰，背景干净，无文字、水印和拼图。',
    draft.description,
    styling,
    images.length ? '忠实保留输入图中的面孔、体型、发型、服装和配饰。' : '',
  ] : [
    `制作同一个${type.label}的三视图供短剧创作参考。只输出一张横向三联图，三个等宽画格紧贴排布，无标题、文字、编号和边框。`,
    `从左至右严格为：${type.angles.join('、')}。三格必须为同一个主体，${type.review}。`,
    draft.description,
    styling,
    composed ? '输入左图是人脸身份参考，右图是服饰参考。三个角度都必须使用此人脸和该套服装。'
      : images.length ? '按设定识别并保留输入图中的目标主体及细节，去除无关人物和物件。' : '',
  ]).filter(Boolean).join('\n')
  const quote = await createMaterialQuote('image_generation', draft.name, 1,
    images.length ? [{ bytes: assetReferenceSheet(images), purpose: 'reference_image', mime: 'image/jpeg' }] : [],
    { prompt, aspect_ratio: mode === 'portrait' ? '9:16' : '16:9' })
  try {
    if (assetLicense() !== license) throw new Error('激活账号已切换，请重新打开素材资产库')
    const job: StoredJob = { id: randomUUID(), name: draft.name, target: asset ? { id: asset.id, version: asset.version } : undefined,
      composition: plan ? { draft: plan.draft, scope: plan.scope } : undefined,
      original: 'original' in input ? { canvasId: input.original.canvasId, sourceId: input.original.sourceId, stateId: input.original.stateId } : undefined,
      projectSource: plan?.scope.projectSource,
      state: 'quoted', mode, requestId: randomUUID(), amount: quote.amount, expiresAt: quote.expiresAt, quote }
    save(license, job)
    return describe(job)
  } catch (error) {
    // An old account's grant may only be canceled under that account.
    if (licensing.currentLicenseID() === license) await discardMaterialQuote(quote, randomUUID()).catch(() => undefined)
    throw error
  }
}

const finalErrors = new Set(['QUOTE_EXPIRED', 'QUOTE_CHANGED', 'PROVIDER_CHANGED', 'PROVIDER_UNAVAILABLE', 'INSUFFICIENT_QUOTA', 'AI_BUDGET_UNAVAILABLE'])

export async function updateAssetGeneration(license: string, id: string, submit = false): Promise<AssetGeneration> {
  const job = read(license, id)
  if (active.has(id) || (job.state !== 'working' && !(submit && job.state === 'quoted'))) return describe(job)
  if (job.state === 'quoted' && Date.parse(job.expiresAt) <= Date.now()) {
    job.state = 'failed'
    job.error = '报价已过期，请重新报价'
    save(license, job)
    return describe(job)
  }
  active.add(id)
  try {
    job.state = 'working'
    save(license, job)
    if (!job.jobId) {
      job.jobId = await submitMaterialQuote(job.quote, job.requestId)
      save(license, job)
    }
    const result = await readMaterialJob(job.jobId)
    if (assetLicense() !== license) throw new Error('激活账号已切换，请使用原账号查询原作业')
    job.error = result.diagnostic
    if (result.state === 'succeeded' && result.artifact) {
      let views: Map<AssetImageSlot, Buffer>
      try {
        if (job.mode === 'portrait') {
          if (nativeImage.createFromBuffer(result.artifact).isEmpty()) throw new Error('生成服务未返回可用的人物形象照')
          views = new Map([['portrait', result.artifact]])
        } else {
          views = splitAssetViews(result.artifact)
        }
      } catch (cause) {
        job.state = 'failed'
        job.error = cause instanceof Error ? cause.message : '生成服务返回的参考图无效'
        save(license, job)
        return describe(job)
      }
      const complete = (version: AssetVersion) => {
        job.result = version
        job.state = 'succeeded'
        job.error = undefined
        save(license, job)
      }
      try {
        if (job.composition) {
          saveNewAssetViews(license, job.id, job.composition.draft, job.composition.scope, views, complete)
        } else {
          const target = readPersonalAsset(license, { id: job.target!.id })
          saveAssetViews(license, target.version === job.target!.version ? target : forkAssetGeneration(license, job.id, job.target!), views, complete)
        }
      } catch (cause) {
        job.state = 'working'
        job.result = undefined
        throw cause
      }
    } else if (result.state === 'failed' || result.state === 'canceled') {
      job.state = result.state
      save(license, job)
    } else {
      if (result.state === 'reconciling') job.error = '云端作业待对账，继续查询原作业'
      save(license, job)
    }
    return describe(job)
  } catch (error) {
    if (error instanceof CloudError && !job.jobId && finalErrors.has(error.code)) job.state = 'failed'
    job.error = (error instanceof Error ? error.message : '云端状态暂不可用') + (job.state === 'working' ? '，将继续查询同一作业' : '')
    save(license, job)
    return describe(job)
  } finally {
    active.delete(id)
  }
}

export async function cancelAssetQuote(license: string, id: string) {
  const job = read(license, id)
  if (job.state !== 'quoted' || active.has(id)) return describe(job)
  active.add(id)
  try {
    job.cancelId ??= randomUUID()
    save(license, job)
    await discardMaterialQuote(job.quote, job.cancelId)
    job.state = 'canceled'
    save(license, job)
    return describe(job)
  } finally {
    active.delete(id)
  }
}
