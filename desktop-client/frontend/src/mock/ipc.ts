import type { MediaOperations } from '../../../shared/production'
import type { SettingsOperations } from '../../../shared/settings'
import type { MaterialOperations, MaterialRequest } from '../../../shared/materials'
import type { AssetOperations } from '../../../shared/personal-assets'
import type { CanvasOperations } from '../../../shared/storyboard-canvas'
import type { StyleOperations } from '../../../shared/style-presets'
import { discardPreviewStyle, listPreviewStyles, polishPreviewStyle, quotePreviewStyle, removePreviewStyle, savePreviewStyle } from './style-presets'
import { createPreviewCanvas, listPreviewCanvases, readPreviewCanvas, updatePreviewCanvas } from './storyboard-canvas'
import { bindPreviewAsset, createPreviewAsset, discardPreviewPolish, editPreviewAsset, polishPreviewAsset, previewAsset, previewAssets, previewBindings, previewUsage, quotePreviewPolish, reviewPreviewAsset, unbindPreviewAsset } from './personal-assets'
import { controlDemoWorkflow, listDemoWorkflows, readDemoPipelineProject, readDemoWorkflow, saveDemoAdaptation, saveDemoCuts, saveDemoPipelineProject, startDemoWorkflow } from './storyboard-workflow'
import { ipcApiRoute } from '../api/index.js'
import {
  previewDefaultDirectories, previewDrama, previewLibrary, previewPreferences, previewProductionRuns, previewReportProfile,
  savePreviewPreferences, savePreviewReportProfile, savePreviewTitle,
} from './workbench'
import { previewMaterialContext, previewMaterialPoster, previewMaterialRuns, previewOverviewVersions, previewStoryboard, previewStoryboardProgress, previewStoryboardProject,
  savePreviewNovel, savePreviewStoryboardProject, selectPreviewOverviewVersion, startPreviewMaterial, updatePreviewMaterial } from './materials'

const wrap = (data: unknown) => ({ request_id: 'preview-workbench', data })

function draftTarget() {
  const { draftDir } = previewPreferences().values
  return {
    executable: 'C:\\Users\\Demo\\AppData\\Local\\JianyingPro\\Apps\\JianyingPro.exe',
    version: '11.5.0',
    directory: draftDir,
    directorySource: draftDir === previewDefaultDirectories.draftDir ? 'detected' : 'configured',
    directoryExists: true,
  }
}

const handlers = new Map<string, (input: unknown) => unknown>([
  [ipcApiRoute.test, () => 'hello electron-egg'],
  ['controller/canvas/list', () => wrap(listPreviewCanvases())],
  ['controller/canvas/read', (input) => wrap(readPreviewCanvas((input as CanvasOperations['controller/canvas/read'][0]).id))],
  ['controller/canvas/readSource', () => { throw new Error('请在桌面版查看原片资料') }],
  ['controller/canvas/projectSources', () => wrap([])],
  ['controller/canvas/addSourceProp', () => { throw new Error('请在桌面版标记原片道具') }],
  ['controller/canvas/create', (input) => wrap(createPreviewCanvas(input as CanvasOperations['controller/canvas/create'][0]))],
  ['controller/canvas/update', (input) => wrap(updatePreviewCanvas(input as CanvasOperations['controller/canvas/update'][0]))],
  ['controller/styles/list', () => wrap(listPreviewStyles())],
  ['controller/styles/save', (input) => wrap(savePreviewStyle(input as StyleOperations['controller/styles/save'][0]))],
  ['controller/styles/remove', (input) => wrap(removePreviewStyle(input as StyleOperations['controller/styles/remove'][0]))],
  ['controller/styles/quotePolish', (input) => wrap(quotePreviewStyle(input as StyleOperations['controller/styles/quotePolish'][0]))],
  ['controller/styles/polish', (input) => wrap(polishPreviewStyle(input as StyleOperations['controller/styles/polish'][0]))],
  ['controller/styles/discardPolish', (input) => wrap(discardPreviewStyle(input as StyleOperations['controller/styles/discardPolish'][0]))],
  ['controller/assets/list', () => wrap(previewAssets())],
  ['controller/assets/projectJobs', () => wrap([])],
  ['controller/assets/read', (input) => wrap(previewAsset(input as AssetOperations['controller/assets/read'][0]))],
  ['controller/assets/create', (input) => wrap(createPreviewAsset(input as AssetOperations['controller/assets/create'][0]))],
  ['controller/assets/edit', (input) => wrap(editPreviewAsset(input as AssetOperations['controller/assets/edit'][0]))],
  ['controller/assets/quotePolish', (input) => wrap(quotePreviewPolish(input as AssetOperations['controller/assets/quotePolish'][0]))],
  ['controller/assets/polish', (input) => wrap(polishPreviewAsset(input as AssetOperations['controller/assets/polish'][0]))],
  ['controller/assets/discardPolish', (input) => wrap(discardPreviewPolish(input as AssetOperations['controller/assets/discardPolish'][0]))],
  ['controller/assets/review', (input) => wrap(reviewPreviewAsset(input as AssetOperations['controller/assets/review'][0]))],
  ['controller/assets/bindings', (input) => wrap(previewBindings(input as AssetOperations['controller/assets/bindings'][0]))],
  ['controller/assets/usage', (input) => wrap(previewUsage(input as AssetOperations['controller/assets/usage'][0]))],
  ['controller/assets/bind', (input) => wrap(bindPreviewAsset(input as AssetOperations['controller/assets/bind'][0]))],
  ['controller/assets/unbind', (input) => wrap(unbindPreviewAsset(input as AssetOperations['controller/assets/unbind'][0]))],
  ['controller/settings/get', () => wrap(previewPreferences())],
  ['controller/settings/update', (input) => wrap(savePreviewPreferences(input as SettingsOperations['controller/settings/update'][0]))],
  ['controller/settings/getReportProfile', () => wrap(previewReportProfile())],
  ['controller/settings/updateReportProfile', (input) => wrap(savePreviewReportProfile(input as SettingsOperations['controller/settings/updateReportProfile'][0]))],
  ['controller/fs/pickDirectory', (input) => {
    const { field } = input as SettingsOperations['controller/fs/pickDirectory'][0]
    return wrap(previewPreferences().values[field])
  }],
  ['controller/media/readLibrary', () => wrap(previewLibrary())],
  ['controller/media/listRemakeImports', () => wrap([])],
  ['controller/media/pickWorkDirectory', () => wrap(previewLibrary())],
  ['controller/media/getDrama', (input) => wrap(previewDrama(input as MediaOperations['controller/media/getDrama'][0]))],
  ['controller/media/previewEpisode', () => { throw new Error('请在桌面版播放本机转码成片') }],
  ['controller/media/saveDramaTitle', (input) => wrap(savePreviewTitle(input as MediaOperations['controller/media/saveDramaTitle'][0]))],
  ['controller/materials/inspect', (input) => wrap(previewMaterialContext((input as { dramaId: string }).dramaId))],
  ['controller/materials/previewPoster', (input) => {
    const { dramaId, versionId } = input as MaterialOperations['controller/materials/previewPoster'][0]
    return wrap(previewMaterialPoster(dramaId, versionId))
  }],
  ['controller/materials/overviewVersions', (input) => {
    const { dramaId, kind } = input as MaterialOperations['controller/materials/overviewVersions'][0]
    return wrap(previewOverviewVersions(dramaId, kind))
  }],
  ['controller/materials/selectOverviewVersion', (input) => {
    const { dramaId, kind, versionId } = input as MaterialOperations['controller/materials/selectOverviewVersion'][0]
    return wrap(selectPreviewOverviewVersion(dramaId, kind, versionId))
  }],
  ['controller/materials/analyzeNovel', () => wrap([])],
  ['controller/materials/saveNovel', (input) => {
    const { dramaId, novel } = input as MaterialOperations['controller/materials/saveNovel'][0]
    return wrap(savePreviewNovel(dramaId, novel))
  }],
  ['controller/materials/searchNovel', () => { throw new Error('请在桌面版打开原著搜索') }],
  ['controller/materials/openDramaDirectory', () => { throw new Error('请在桌面版打开本机素材目录') }],
  ['controller/materials/list', (input) => {
    const { dramaId, scope } = input as MaterialOperations['controller/materials/list'][0]
    return wrap(previewMaterialRuns(dramaId, scope))
  }],
  ['controller/materials/start', (input) => wrap(startPreviewMaterial(input as MaterialRequest))],
  ['controller/materials/check', (input) => wrap(updatePreviewMaterial((input as { id: string }).id))],
  ['controller/materials/open', () => { throw new Error('请在桌面版打开本机制作材料') }],
  ['controller/materials/storyboardProgress', (input) => wrap(previewStoryboardProgress((input as { dramaId: string }).dramaId))],
  ['controller/materials/listWorkflows', (input) => {
    const { dramaId } = input as { dramaId?: string }
    return wrap(dramaId === undefined ? [] : listDemoWorkflows(dramaId))
  }],
  ['controller/materials/readWorkflow', (input) => wrap(readDemoWorkflow(input as MaterialOperations['controller/materials/readWorkflow'][0]))],
  ['controller/materials/startWorkflow', (input) => wrap(startDemoWorkflow(input as MaterialOperations['controller/materials/startWorkflow'][0]))],
  ['controller/materials/controlWorkflow', (input) => wrap(controlDemoWorkflow(input as MaterialOperations['controller/materials/controlWorkflow'][0]))],
  ['controller/materials/savePhysicalCuts', (input) => wrap(saveDemoCuts(input as MaterialOperations['controller/materials/savePhysicalCuts'][0]))],
  ['controller/materials/saveAdaptationReview', (input) => wrap(saveDemoAdaptation(input as MaterialOperations['controller/materials/saveAdaptationReview'][0]))],
  ['controller/materials/exportDramaAnalysis', () => { throw new Error('请在桌面版导出剧情解析资料') }],
  ['controller/materials/readPipelineProject', (input) => {
    const { dramaId } = input as MaterialOperations['controller/materials/readPipelineProject'][0]
    const drama = previewDrama({ id: dramaId })?.drama
    return wrap(readDemoPipelineProject(dramaId, drama?.outputTitle || drama?.name || ''))
  }],
  ['controller/materials/sourceEpisodeFormats', () => wrap([])],
  ['controller/materials/listPipelineTitles', () => wrap(Object.fromEntries(
    previewLibrary().dramas.map(({ id, outputTitle, name }) => [id, readDemoPipelineProject(id, outputTitle || name).title]),
  ))],
  ['controller/materials/savePipelineProject', (input) => {
    const { dramaId, project, styleSelection } = input as MaterialOperations['controller/materials/savePipelineProject'][0]
    return wrap(saveDemoPipelineProject(dramaId, project, styleSelection))
  }],
  ['controller/materials/readStoryboard', (input) => {
    const { outputId, episode } = input as MaterialOperations['controller/materials/readStoryboard'][0]
    return wrap(previewStoryboard(outputId, episode))
  }],
  ['controller/materials/getStoryboardProject', (input) => wrap(previewStoryboardProject((input as { dramaId: string }).dramaId))],
  ['controller/materials/saveStoryboardProject', (input) => {
    const { dramaId, project } = input as MaterialOperations['controller/materials/saveStoryboardProject'][0]
    return wrap(savePreviewStoryboardProject(dramaId, project))
  }],
  ['controller/production/list', () => wrap(previewProductionRuns())],
  ['controller/jianying/findInputs', () => wrap(previewLibrary().dramas)],
  ['controller/jianying/getTarget', () => wrap(draftTarget())],
  ['controller/jianying/rescanTarget', () => wrap(draftTarget())],
  ['controller/jianying/pickDraftDirectory', () => {
    const settings = previewPreferences()
    savePreviewPreferences({ expectedRevision: settings.revision, values: { ...settings.values, draftDir: 'D:\\演示素材\\剪映草稿' } })
    return wrap(draftTarget())
  }],
])

export const mockIpc = {
  async invoke(channel: string, input?: unknown) {
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`Web Mock 尚未登记通道 ${channel}`)
    return handler(input)
  },
}
