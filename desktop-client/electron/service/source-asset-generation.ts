import { setTimeout as delay } from 'node:timers/promises'
import type { AssetSourceSelection, ProjectSourceAsset } from '../../shared/personal-assets'
import type { SourceAssetProgress, SourceAssetTaskItem } from '../../shared/storyboard-workflow'
import { quoteCharacterAnalysis, updateCharacterAnalysis } from './character-analysis'
import { projectAssetJobs, quoteAssetGeneration, updateAssetGeneration } from './personal-asset-jobs'
import { projectCharacterEvidence, readProjectSources } from './project-source-assets'

const activeProjects = new Set<string>()
const diagnostic = (error: unknown) => error instanceof Error ? error.message : String(error)

async function finish<T extends { state: string }>(job: T, check: () => Promise<T>, signal: AbortSignal) {
  const deadline = Date.now() + 8 * 60_000
  while (job.state === 'working') {
    if (Date.now() >= deadline) throw new Error('云端仍在处理，可继续查询原任务')
    await delay(2200, undefined, { signal })
    job = await check()
  }
  return job
}

export async function generateSourceAssets(license: string, dramaId: string, episode: string, signal: AbortSignal,
  onProgress: (progress: SourceAssetProgress) => void, previous?: SourceAssetProgress) {
  const project = JSON.stringify([license, dramaId])
  const progress: SourceAssetProgress = { phase: 'waiting', processed: 0, failed: 0, imagesReady: 0, imagesFailed: 0 }
  const items = new Map((previous?.items ?? []).map((item) => [item.id, { ...item }]))
  let logs = [...previous?.logs ?? []]
  const emit = () => onProgress({ ...progress, items: [...items.values()].map((item) => ({ ...item })), logs })
  const record = (message: string, item?: string, error = false) => {
    logs = [...logs.slice(-999), { at: new Date().toISOString(), message, item, error }]
    emit()
  }
  const publish = (phase: SourceAssetProgress['phase'], current?: string, message?: string) => {
    progress.phase = phase
    progress.current = current
    if (message) record(message, current)
    else emit()
  }
  const mark = (item: SourceAssetTaskItem, state: SourceAssetTaskItem['state'], message: string) => {
    item.state = state
    item.detail = message
    record(message, item.name, state === 'failed')
  }
  let acquired = false
  try {
    if (activeProjects.has(project)) publish('waiting', undefined, '等待同剧其他素材任务')
    while (activeProjects.has(project)) await delay(1200, undefined, { signal })
    signal.throwIfAborted()
    activeProjects.add(project)
    acquired = true
    publish('catalog', undefined, previous ? '继续处理，校对素材清单与已有结果' : '开始整理本集素材清单')
    const sources = readProjectSources(license, dramaId).filter(({ episodes }) => episodes.includes(episode))
    progress.total = sources.length
    const syncLooks = (asset: ProjectSourceAsset) => {
      const looks = asset.states.filter((look) => look.episode === episode || look.evidence?.some((item) => item.episode === episode))
      const lookItems = looks.map((look): SourceAssetTaskItem => {
        const id = JSON.stringify([asset.id, look.selection.stateId])
        const prior = items.get(id)
        return { ...prior, id, parentId: asset.id, kind: 'person', name: asset.name + ' · ' + look.label,
          state: prior?.state === 'done' ? 'done' : 'pending' }
      })
      const lookIds = new Set(lookItems.map(({ id }) => id))
      for (const [key, child] of items) if (child.parentId === asset.id && !lookIds.has(key)) items.delete(key)
      for (const child of lookItems) items.set(child.id, child)
      return { looks, lookItems }
    }
    const sourceIds = new Set(sources.map(({ id }) => id))
    for (const [id, item] of items) if (!sourceIds.has(item.parentId ?? id)) items.delete(id)
    for (const { id, name, kind } of sources) {
      const prior = items.get(id)
      items.set(id, prior?.state === 'done' ? { ...prior, name } : { id, name, kind, state: 'pending' })
    }
    for (const item of items.values()) if (item.parentId && item.state !== 'done') {
      item.state = 'pending'
      item.detail = undefined
    }
    for (const source of sources) if (source.kind === 'person' && source.analysisJob?.state === 'succeeded') syncLooks(source)
    record(`已列出 ${sources.length} 项人物、场景和道具`)
    if (!sources.length) throw new Error('本集反推结果没有可用于生成的人物、场景或道具')
    const evidenceFor = (id: string) => projectCharacterEvidence(license, { dramaId, roleId: id })
    const failures: string[] = []
    const generateImage = async (asset: ProjectSourceAsset, original: AssetSourceSelection, item: SourceAssetTaskItem) => {
      const cached = projectAssetJobs(license, dramaId).find((job) =>
        job.projectSource?.id === asset.id && job.original?.stateId === original.stateId &&
        (job.state === 'awaiting_review' || job.state === 'succeeded'))
      if (cached) {
        item.jobId = cached.id
        publish('reuse', item.name)
        return '已复用生成结果'
      }
      publish('quote', item.name)
      mark(item, 'processing', '准备参考图并获取生图报价')
      let job = await quoteAssetGeneration(license, { original, reviewRequired: true })
      const id = job.id
      signal.throwIfAborted()
      if (job.state === 'quoted') job = await updateAssetGeneration(license, id, true)
      if (job.state !== 'quoted' && job.state !== 'canceled') item.jobId = id
      if (job.state === 'working') {
        publish(job.progress === 'queued' ? 'queued' : 'generating', item.name)
        mark(item, 'processing', job.progress === 'queued' ? '生图已提交，正在排队' : '云端正在生图')
        job = await finish(job, async () => {
          const updated = await updateAssetGeneration(license, id)
          const phase = updated.progress === 'queued' ? 'queued' : 'generating'
          if (updated.state === 'working' && progress.phase !== phase) {
            publish(phase, item.name)
            mark(item, 'processing', phase === 'queued' ? '云端生图排队中' : '云端正在生图')
          }
          return updated
        }, signal)
      }
      if (!['awaiting_review', 'succeeded'].includes(job.state)) throw new Error(job.error || '首版素材生成失败')
      return job.state === 'succeeded' ? '图片已入库' : '图片已生成，待验收'
    }
    const generate = async (asset: ProjectSourceAsset, original: AssetSourceSelection, item: SourceAssetTaskItem) => {
      try {
        const message = await generateImage(asset, original, item)
        progress.imagesReady++
        mark(item, 'done', message)
      } catch (error) {
        signal.throwIfAborted()
        progress.imagesFailed++
        mark(item, 'failed', diagnostic(error))
        throw error
      }
    }
    for (const source of sources) {
      signal.throwIfAborted()
      const item = items.get(source.id)!
      const previousFailures = failures.length
      try {
        if (source.kind !== 'person') {
          await generate(source, source.selection, item)
          continue
        }
        publish('character', source.name)
        mark(item, 'processing', '开始人物与装造分析')
        let analysis = await quoteCharacterAnalysis(license, dramaId, evidenceFor(source.id))
        const id = analysis.id
        signal.throwIfAborted()
        if (analysis.state === 'quoted') {
          analysis = await updateCharacterAnalysis(license, { id, action: 'submit' }, (_, roleId) => evidenceFor(roleId))
        }
        analysis = await finish(analysis, () => updateCharacterAnalysis(license, { id, action: 'check' }, (_, roleId) => evidenceFor(roleId)), signal)
        if (analysis.state !== 'succeeded') throw new Error(analysis.error || '人物与装造分析失败')
        const asset = readProjectSources(license, dramaId).find(({ id }) => id === source.id)
        if (asset?.analysisJob?.id !== id) throw new Error('人物的原片证据已更新，可补生成首版素材')
        const { looks, lookItems } = syncLooks(asset)
        if (!looks.length) throw new Error('本集缺少可核对的装造，请在素材中补充')
        mark(item, 'processing', `人物分析完成，识别到 ${looks.length} 套装造`)
        for (const [index, look] of looks.entries()) {
          signal.throwIfAborted()
          try { await generate(asset, look.selection, lookItems[index]!) }
          catch (error) {
            signal.throwIfAborted()
            failures.push(source.name + ' · ' + look.label + ' · ' + diagnostic(error))
          }
        }
        if (failures.length > previousFailures) mark(item, 'failed', '部分装造生成失败，见对应装造')
        else mark(item, 'done', `${looks.length} 套装造已生成`)
      } catch (error) {
        signal.throwIfAborted()
        failures.push(source.name + ' · ' + diagnostic(error))
        if (item.state !== 'failed') mark(item, 'failed', diagnostic(error))
      } finally {
        if (!signal.aborted) {
          progress.processed++
          if (failures.length > previousFailures) progress.failed++
          emit()
        }
      }
    }
    publish('finished', undefined, failures.length ? '本轮处理结束，部分素材待重试或补充' : '本轮素材处理完成')
    if (failures.length) throw new Error(failures.join('\n'))
  } catch (error) {
    if (signal.aborted) record('本机暂停处理，已提交的云端作业可继续查询')
    else if (progress.phase !== 'finished') record(diagnostic(error), undefined, true)
    throw error
  } finally {
    if (acquired) activeProjects.delete(project)
  }
}
