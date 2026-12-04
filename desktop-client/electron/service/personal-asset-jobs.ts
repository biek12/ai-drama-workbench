import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { nativeImage } from 'electron'
import { assetKinds, personThreeViewPrompt } from '../../shared/personal-assets'
import { sourceStyle, visualStyleDirection } from '../../shared/style-presets'
import type { AssetComposition, AssetDraft, AssetGeneration, AssetImageSlot, AssetOperations, AssetSourceSelection, AssetVersion, CharacterGenerationSettings } from '../../shared/personal-assets'
import { CloudError } from './cloud'
import { licensing } from './license-session'
import { createMaterialQuote, discardMaterialQuote, readMaterialJob, submitMaterialQuote } from './material-cloud'
import type { MaterialQuote } from './material-cloud'
import {
  approveAssetViews, assetDatabase, assetLicense, assetReferenceImage, assetReferenceSheet, assetText, assetTransaction, forkAssetGeneration,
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
  regenerate?: string
}

const active = new Set<string>()
const quotingSources = new Set<string>()

function read(license: string, id: string): StoredJob {
  const row = assetDatabase().prepare('SELECT record FROM personal_asset_generation WHERE license_id = ? AND id = ?').get(license, id)
  if (typeof row?.record !== 'string') throw new Error('找不到该资产生成任务')
  return JSON.parse(row.record) as StoredJob
}

function save(license: string, job: StoredJob) {
  job.updatedAt = new Date().toISOString()
  if (job.reviewRequired) {
    const labels = { quoted: '已取得生图报价', working: job.jobId
      ? job.progress === 'running' ? '云端正在生图' : '云端作业已受理，等待生图'
      : '正在提交生图请求', awaiting_review: '图片已生成，待验收', succeeded: '图片已验收入库',
      failed: '生图失败', canceled: '生图任务已取消' }
    const message = [labels[job.state], job.error].filter(Boolean).join(' · ')
    if (job.logs?.at(-1)?.message !== message) {
      job.logs = [...job.logs?.slice(-199) ?? [], { at: job.updatedAt, message, error: !!job.error || job.state === 'failed' }]
    }
  }
  assetDatabase().prepare(`INSERT INTO personal_asset_generation VALUES (?, ?, ?)
    ON CONFLICT(license_id, id) DO UPDATE SET record = excluded.record`).run(license, job.id, JSON.stringify(job))
}

function describe(job: StoredJob): AssetGeneration {
  const { id, name, state, amount, expiresAt, error, result, mode, target, original, projectSource, progress, reviewRequired } = job
  return { id, name, state, amount, expiresAt, error, result, mode, target, original, projectSource, progress, reviewRequired, updatedAt: job.updatedAt,
    projectId: job.composition?.scope.projectId, kind: job.composition?.draft.kind, description: reviewRequired ? job.composition?.draft.description : undefined,
    characterSettings: job.characterSettings, logs: job.logs,
    regenerateFrom: job.regenerate, replacedCandidate: state === 'awaiting_review' || state === 'succeeded' ? job.regenerate : undefined }
}

export function listAssetJobs(license: string): AssetGeneration[] {
  return assetDatabase().prepare(`SELECT record FROM personal_asset_generation WHERE license_id = ?
    ORDER BY json_extract(record, '$.expiresAt') DESC`).all(license).map(({ record }) => describe(JSON.parse(String(record)) as StoredJob))
}

export function projectAssetJobs(license: string, dramaId?: string): AssetGeneration[] {
  if (dramaId !== undefined) validAssetProject(dramaId)
  const query = "SELECT record FROM personal_asset_generation WHERE license_id = ? AND json_extract(record, '$.reviewRequired') = 1"
  const rows = dramaId === undefined ? assetDatabase().prepare(query + ' ORDER BY rowid DESC').all(license)
    : assetDatabase().prepare(query + " AND json_extract(record, '$.composition.scope.projectId') = ? ORDER BY rowid DESC").all(license, dramaId)
  return rows.map(({ record }) => describe(JSON.parse(String(record)) as StoredJob))
}

function candidateBytes(license: string, job: StoredJob) {
  if (!job.reviewRequired || job.state !== 'awaiting_review') throw new Error('该任务暂无待确认结果')
  const row = assetDatabase().prepare('SELECT image FROM personal_asset_candidate WHERE license_id = ? AND id = ?').get(license, job.id)
  if (!(row?.image instanceof Uint8Array)) throw new Error('找不到该任务的预览图')
  return Buffer.from(row.image)
}

export function readAssetCandidate(license: string, id: string): string[] {
  return [...splitAssetViews(candidateBytes(license, read(license, id))).values()].map((bytes) => 'data:image/png;base64,' + bytes.toString('base64'))
}

function deleteCandidate(license: string, id: string) {
  assetDatabase().prepare('DELETE FROM personal_asset_candidate WHERE license_id = ? AND id = ?').run(license, id)
}

export function acceptAssetCandidate(license: string, id: string): AssetGeneration {
  const job = read(license, id)
  if (!job.reviewRequired || !job.composition?.scope.projectId) throw new Error('找不到本剧生成任务')
  if (job.state === 'succeeded') return describe(job)
  const replacement = assetDatabase().prepare(`SELECT 1 FROM personal_asset_generation WHERE license_id = ?
    AND json_extract(record, '$.regenerate') = ? AND json_extract(record, '$.state') = 'working' LIMIT 1`).get(license, id)
  if (replacement) throw new Error('该素材正在重新生成，请等待新结果')
  const views = splitAssetViews(candidateBytes(license, job))
  const { draft, scope } = job.composition
  saveNewAssetViews(license, id, draft, scope, views, (result) => {
    approveAssetViews(license, result)
    job.result = result
    job.state = 'succeeded'
    job.error = undefined
    save(license, job)
    deleteCandidate(license, id)
  })
  return describe(job)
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

async function originalPlan(license: string,
  input: AssetSourceSelection & { description?: string; characterSettings?: CharacterGenerationSettings }, reviewRequired = false) {
  const { canvasId, sourceId, stateId } = input
  const { source, canvas, root, identity, look, lookCount } = resolveProjectSource(license, input)
  validAssetProject(canvas.dramaId)
  if (source.kind === 'person' && reviewRequired) {
    if (lookCount === undefined) throw new Error('请先完成人物与装造分析')
    if (!look && (stateId || lookCount > 0)) throw new Error('请选择本次生成使用的一套装造')
  }
  const images: Buffer[] = []
  const referenceKinds: ('face' | 'frame')[] = []
  const references = source.kind === 'person' && reviewRequired && !look
    ? source.originalReferences.filter(({ kind }) => kind === 'face') : source.originalReferences
  for (const reference of references) {
    const image = await readMaterialFile(path.join(root, reference.file), 8 * 1024 * 1024).catch(() => undefined)
    if (!image || nativeImage.createFromBuffer(image).isEmpty()) continue
    images.push(image)
    referenceKinds.push(reference.kind)
    if (images.length === 2) break
  }
  let characterSettings: CharacterGenerationSettings | undefined
  let description = input.description === undefined ? source.description : assetText(input.description, '生成设定', 2000, true)
  if (source.kind === 'person' && (reviewRequired || input.characterSettings)) {
    const settings = input.characterSettings ?? source.characterSettings
    characterSettings = { identity: assetText(settings?.identity, '人物外形', 600, true), wardrobe: assetText(settings?.wardrobe, '本套装造', 1000) }
    if (!characterSettings.identity && !images.length) throw new Error('请先补充人物外形或选有参考图的装造')
    description = [characterSettings.identity && '人物外形：' + characterSettings.identity, '本套装造：' + characterSettings.wardrobe].filter(Boolean).join('\n')
  } else if (source.kind === 'person' && !images.length && !description) {
    throw new Error('请先填写人物外形')
  }
  const draft = { kind: source.kind, name: [...(look ? source.name + ' · ' + look.label : source.name)].slice(0, 80).join(''), description }
  const scope: AssetScope = { projectId: canvas.dramaId, roleName: source.kind === 'person' ? source.name : undefined,
    originalSource: { canvasId, sourceId, stateId, episode: canvas.episode }, projectSource: identity && { id: identity.id, stateId,
      scope: look && new Set(look.evidence?.map(({ episode }) => episode)).size > 1 ? 'project' : source.state ? 'episode' : identity.scope,
      episode: canvas.episode, startMs: source.state?.startMs, endMs: source.state?.endMs, look: look?.label, evidence: look?.evidence } }
  const referenceDirection = look && referenceKinds[0] === 'frame' && referenceKinds[1] === 'face'
    ? '左侧原片画面用于核对本套装造，右侧人脸裁图用于锁定同一演员的面孔。所有角度只使用本套装造。'
    : characterSettings && referenceKinds.every((kind) => kind === 'face') && images.length
      ? '人脸裁图只用于锁定面孔。服装、妆发和配件以本套装造为准。' : ''
  return { draft, scope, images, characterSettings, referenceDirection }
}

export async function quoteAssetGeneration(license: string, input: AssetOperations['controller/assets/quote'][0]) {
  if (!input || typeof input !== 'object') throw new Error('资产生成参数无效')
  if (!('original' in input)) return makeAssetQuote(license, input)
  const { sourceId, canvasId, stateId } = input.original ?? {}
  if (typeof sourceId !== 'string' || typeof canvasId !== 'string') throw new Error('原片引用无效')
  const { identity } = resolveProjectSource(license, input.original)
  const reviewRequired = input.reviewRequired === true
  const key = JSON.stringify([license, identity?.id ?? sourceId, stateId, reviewRequired])
  const sourceIds = identity?.sourceIds ?? [sourceId]
  const jobs = listAssetJobs(license).filter((job) => !!job.reviewRequired === reviewRequired && job.original && job.original.stateId === stateId &&
    (identity && job.projectSource?.id === identity.id || sourceIds.includes(job.original.sourceId)))
  if (input.regenerate && (!reviewRequired || !jobs.some((job) => job.id === input.regenerate && ['awaiting_review', 'succeeded'].includes(job.state)))) {
    throw new Error('素材结果已变化，请重新打开验收列表')
  }
  const existing = jobs.find((job) => job.state === 'working' || job.state === 'quoted' && Date.parse(job.expiresAt) > Date.now())
    ?? jobs.find((job) => job.state === 'awaiting_review' && job.id !== input.regenerate)
  if (existing) return existing
  if (quotingSources.has(key)) throw new Error('正在获取报价')
  quotingSources.add(key)
  try { return await makeAssetQuote(license, input) }
  finally { quotingSources.delete(key) }
}

async function makeAssetQuote(license: string, input: AssetOperations['controller/assets/quote'][0]) {
  const composed = 'composition' in input
  const original = 'original' in input ? await originalPlan(license, input.original, input.reviewRequired === true) : undefined
  const plan = composed ? composition(license, input.composition) : original
  const asset = 'asset' in input ? requireCurrentAsset(license, input.asset) : undefined
  const mode = 'asset' in input ? input.mode ?? 'views' : 'views'
  if (!['views', 'portrait'].includes(mode) || mode === 'portrait' && asset?.kind !== 'person') throw new Error('生成类型无效')
  const draft = plan?.draft ?? asset!
  const reference = asset && assetReferenceImage(license, asset)
  const images = plan?.images ?? (reference ? [reference] : [])
  if (!images.length && !draft.description.trim()) throw new Error('请先填写资产的外观与设定，或添加一张参考图')
  const type = assetKinds[draft.kind]
  const preset = 'original' in input && plan?.scope.projectId
    ? readPipelineProject(plan.scope.projectId).stylePreset ?? sourceStyle : undefined
  const styling = preset ? visualStyleDirection(preset, 'image') : ''
  const referenceDirection = composed ? '输入左图是人脸身份参考，右图是服饰参考。三个角度都必须使用此人脸和该套服装。'
    : original?.referenceDirection || (images.length ? '按设定识别并保留输入图中的目标主体及细节，去除无关人物和物件。' : '')
  const personViews = mode === 'views' && draft.kind === 'person'
  const prompt = personViews ? personThreeViewPrompt(draft, referenceDirection, preset?.id === sourceStyle.id ? undefined : preset)
    : (mode === 'portrait' ? [
    '为短剧制作一张人物定妆照。单人正面全身，头到脚完整可见，面部、发型、服装、配饰清晰，背景干净，无文字、水印和拼图。',
    draft.description,
    styling,
    images.length ? '忠实保留输入图中的面孔、体型、发型、服装和配饰。' : '',
  ] : [
    `制作同一个${type.label}的三视图供短剧创作参考。只输出一张横向三联图，三个等宽画格紧贴排布，无标题、文字、编号和边框。`,
    `从左至右严格为：${type.angles.join('、')}。三格必须为同一个主体，${type.review}。`,
    draft.description,
    styling,
    referenceDirection,
  ]).filter(Boolean).join('\n')
  const quote = await createMaterialQuote('image_generation', draft.name, 1,
    images.length ? [{ bytes: assetReferenceSheet(images), purpose: 'reference_image', mime: 'image/jpeg' }] : [],
    { prompt, aspect_ratio: mode === 'portrait' ? '9:16' : '16:9' }, license)
  try {
    if (assetLicense() !== license) throw new Error('激活账号已切换，请重新打开素材资产库')
    const job: StoredJob = { id: randomUUID(), name: draft.name, target: asset ? { id: asset.id, version: asset.version } : undefined,
      composition: plan ? { draft: plan.draft, scope: plan.scope } : undefined,
      original: 'original' in input ? { canvasId: input.original.canvasId, sourceId: input.original.sourceId, stateId: input.original.stateId } : undefined,
      projectSource: plan?.scope.projectSource,
      characterSettings: original?.characterSettings,
      reviewRequired: 'original' in input && input.reviewRequired === true, regenerate: 'original' in input ? input.regenerate : undefined,
      state: 'quoted', mode, requestId: randomUUID(), amount: quote.amount, expiresAt: quote.expiresAt, quote }
    save(license, job)
    return describe(job)
  } catch (error) {
    // An old account's grant may only be canceled under that account.
    if (licensing.currentLicenseID() === license) await discardMaterialQuote(quote, randomUUID(), license).catch(() => undefined)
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
    job.progress ??= 'queued'
    save(license, job)
    if (!job.jobId) {
      job.jobId = await submitMaterialQuote(job.quote, job.requestId, license)
      save(license, job)
    }
    const result = await readMaterialJob(job.jobId, true, undefined, license)
    if (assetLicense() !== license) throw new Error('激活账号已切换，请使用原账号查询原作业')
    job.error = result.diagnostic
    job.progress = ['running', 'archiving'].includes(result.state) ? 'running' : 'queued'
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
      if (job.reviewRequired) {
        const ready: StoredJob = { ...job, state: 'awaiting_review', error: undefined }
        assetTransaction(() => {
          assetDatabase().prepare('INSERT INTO personal_asset_candidate VALUES (?, ?, ?)').run(license, id, result.artifact!)
          save(license, ready)
          if (ready.regenerate) {
            const previous = read(license, ready.regenerate)
            if (previous.state === 'awaiting_review') {
              previous.state = 'canceled'
              save(license, previous)
              deleteCandidate(license, previous.id)
            }
          }
        })
        return describe(ready)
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
    } else if (result.state === 'failed' || result.state === 'canceled' || result.state === 'result_expired' || result.state === 'reconciling') {
      job.state = result.state === 'canceled' ? 'canceled' : 'failed'
      if (result.state === 'result_expired') job.error = '生成结果已过期，请重新生成'
      if (result.state === 'reconciling') job.error = '云端结果待核实，本次生成已失败，可重新生成'
      save(license, job)
    } else {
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
    await discardMaterialQuote(job.quote, job.cancelId, license)
    job.state = 'canceled'
    save(license, job)
    return describe(job)
  } finally {
    active.delete(id)
  }
}
