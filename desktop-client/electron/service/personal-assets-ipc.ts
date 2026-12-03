import { randomUUID } from 'node:crypto'
import { dialog, ipcMain } from 'electron'
import type { BrowserWindow } from 'electron'
import type { AssetOperations } from '../../shared/personal-assets'
import type { IPCResult } from '../../shared/settings'
import { readMaterialFile } from './material-media'
import {
  approveAssetViews, assetBindings, assetDetails, assetLicense, bindPersonalAsset, createPersonalAsset, editPersonalAsset,
  assetUsage, listPersonalAssets, promotePersonalAsset, readPersonalAsset, requireCurrentAsset, saveAssetViews, splitAssetViews, unbindPersonalAsset, validAssetProject,
} from './personal-asset-store'
import { acceptAssetCandidate, cancelAssetQuote, listAssetJobs, projectAssetJobs, quoteAssetGeneration, readAssetCandidate, updateAssetGeneration } from './personal-asset-jobs'
import { discardAssetPolish, polishAsset, quoteAssetPolish } from './personal-asset-polish'
import { quoteCharacterAnalysis, updateCharacterAnalysis } from './character-analysis'
import { projectCharacterEvidence } from './project-source-assets'

export function registerPersonalAssetsIpc(window: BrowserWindow) {
  const channels: (keyof AssetOperations)[] = []
  function handle<C extends keyof AssetOperations>(channel: C, action: (license: string, input: AssetOperations[C][0]) => AssetOperations[C][1] | Promise<AssetOperations[C][1]>) {
    ipcMain.handle(channel, async (event, input: AssetOperations[C][0]): Promise<IPCResult<AssetOperations[C][1]>> => {
      const request_id = randomUUID()
      if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
        return { request_id, error: { message: '该窗口无权管理素材资产' } }
      }
      try { return { request_id, data: await action(assetLicense(), input) } }
      catch (cause) { return { request_id, error: { message: cause instanceof Error ? cause.message : '素材资产操作失败' } } }
    })
    channels.push(channel)
  }
  handle('controller/assets/list', (license) => ({ assets: listPersonalAssets(license), jobs: listAssetJobs(license).filter(({ reviewRequired }) => !reviewRequired) }))
  handle('controller/assets/read', (license, input) => assetDetails(license, readPersonalAsset(license, input)))
  handle('controller/assets/create', (license, input) => assetDetails(license, createPersonalAsset(license, input)))
  handle('controller/assets/edit', (license, input) => assetDetails(license, editPersonalAsset(license, input)))
  handle('controller/assets/promote', (license, input) => assetDetails(license, promotePersonalAsset(license, input)))
  handle('controller/assets/quotePolish', quoteAssetPolish)
  handle('controller/assets/polish', polishAsset)
  handle('controller/assets/discardPolish', discardAssetPolish)
  handle('controller/assets/quoteCharacterAnalysis', (license, input) => {
    validAssetProject(input?.dramaId)
    return quoteCharacterAnalysis(license, input.dramaId, projectCharacterEvidence(license, input))
  })
  handle('controller/assets/updateCharacterAnalysis', (license, input) =>
    updateCharacterAnalysis(license, input, (dramaId, roleId) => projectCharacterEvidence(license, { dramaId, roleId })))
  handle('controller/assets/review', (license, input) => assetDetails(license, approveAssetViews(license, input)))
  handle('controller/assets/importView', async (license, input) => {
    const asset = requireCurrentAsset(license, input)
    if (input.angle === 'portrait' ? asset.kind !== 'person' : ![0, 1, 2, 'sheet'].includes(input.angle)) throw new Error('参考图类型无效')
    const selection = await dialog.showOpenDialog(window, {
      title: input.angle === 'portrait' ? '选择人物形象照' : input.angle === 'sheet' ? '选择横向三联图' : '选择三视图参考图',
      properties: ['openFile'], filters: [{ name: 'JPEG / PNG', extensions: ['jpg', 'jpeg', 'png'] }],
    })
    if (selection.canceled || !selection.filePaths[0]) return null
    const bytes = await readMaterialFile(selection.filePaths[0], 8 * 1024 * 1024)
    if (assetLicense() !== license) throw new Error('激活账号已切换，请重新打开素材资产库')
    const views = input.angle === 'sheet' ? splitAssetViews(bytes) : new Map([[input.angle, bytes]])
    return assetDetails(license, saveAssetViews(license, input, views))
  })
  handle('controller/assets/bindings', (license, { dramaId }) => {
    validAssetProject(dramaId)
    return assetBindings(license, dramaId, true)
  })
  handle('controller/assets/bind', bindPersonalAsset)
  handle('controller/assets/usage', (license, { id }) => assetUsage(license, id))
  handle('controller/assets/unbind', unbindPersonalAsset)
  handle('controller/assets/quote', quoteAssetGeneration)
  handle('controller/assets/projectJobs', (license, { dramaId }) => projectAssetJobs(license, dramaId))
  handle('controller/assets/candidate', (license, { id }) => readAssetCandidate(license, id))
  handle('controller/assets/acceptCandidate', (license, { id }) => acceptAssetCandidate(license, id))
  handle('controller/assets/submit', (license, { id }) => updateAssetGeneration(license, id, true))
  handle('controller/assets/check', (license, { id }) => updateAssetGeneration(license, id))
  handle('controller/assets/cancel', (license, { id }) => cancelAssetQuote(license, id))
  window.once('closed', () => channels.forEach((channel) => ipcMain.removeHandler(channel)))
}
