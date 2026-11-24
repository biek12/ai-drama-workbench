import type { MediaOperations } from '../../../shared/production'
import type { SettingsOperations } from '../../../shared/settings'
import type { MaterialOperations, MaterialRequest } from '../../../shared/materials'
import { ipcApiRoute } from '../api/index.js'
import {
  previewDefaultDirectories, previewDrama, previewLibrary, previewPreferences, previewProductionRuns, previewReportProfile,
  savePreviewPreferences, savePreviewReportProfile, savePreviewTitle,
} from './workbench'
import { previewMaterialContext, previewMaterialPoster, previewMaterialRuns, previewStoryboard, previewStoryboardProgress, previewStoryboardProject,
  savePreviewStoryboardProject, startPreviewMaterial, updatePreviewMaterial } from './materials'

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
  ['controller/settings/get', () => wrap(previewPreferences())],
  ['controller/settings/update', (input) => wrap(savePreviewPreferences(input as SettingsOperations['controller/settings/update'][0]))],
  ['controller/settings/getReportProfile', () => wrap(previewReportProfile())],
  ['controller/settings/updateReportProfile', (input) => wrap(savePreviewReportProfile(input as SettingsOperations['controller/settings/updateReportProfile'][0]))],
  ['controller/fs/pickDirectory', (input) => {
    const { field } = input as SettingsOperations['controller/fs/pickDirectory'][0]
    return wrap(previewPreferences().values[field])
  }],
  ['controller/media/readLibrary', () => wrap(previewLibrary())],
  ['controller/media/pickWorkDirectory', () => wrap(previewLibrary())],
  ['controller/media/getDrama', (input) => wrap(previewDrama(input as MediaOperations['controller/media/getDrama'][0]))],
  ['controller/media/previewEpisode', () => { throw new Error('请在桌面版播放本机转码成片') }],
  ['controller/media/saveDramaTitle', (input) => wrap(savePreviewTitle(input as MediaOperations['controller/media/saveDramaTitle'][0]))],
  ['controller/materials/inspect', (input) => wrap(previewMaterialContext((input as { dramaId: string }).dramaId))],
  ['controller/materials/previewPoster', (input) => wrap(previewMaterialPoster((input as { dramaId: string }).dramaId))],
  ['controller/materials/list', (input) => {
    const { dramaId, scope } = input as MaterialOperations['controller/materials/list'][0]
    return wrap(previewMaterialRuns(dramaId, scope))
  }],
  ['controller/materials/start', (input) => wrap(startPreviewMaterial(input as MaterialRequest))],
  ['controller/materials/check', (input) => wrap(updatePreviewMaterial((input as { id: string }).id))],
  ['controller/materials/open', () => { throw new Error('请在桌面版打开本机制作材料') }],
  ['controller/materials/storyboardProgress', (input) => wrap(previewStoryboardProgress((input as { dramaId: string }).dramaId))],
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
