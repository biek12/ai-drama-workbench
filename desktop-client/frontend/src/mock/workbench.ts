import { defaultPreferences, type DirectoryField, type PreferenceSnapshot, type ReportProfile, type SettingsOperations } from '../../../shared/settings'
import type { DramaDetail, DramaLibrary, MediaOperations, ProductionRun } from '../../../shared/production'
import { demoWorkDirectory, exampleDramaLibrary } from '../demo/production'

export const previewDefaultDirectories = {
  workDir: demoWorkDirectory,
  outputDir: 'D:\\演示素材\\转码成片',
  draftDir: 'C:\\Users\\Demo\\AppData\\Local\\JianyingPro\\User Data\\Projects\\com.lveditor.draft',
}
const settingsKey = 'workbench-preview-preferences'
const titlesKey = 'workbench-preview-library-titles'
const reportKey = 'workbench-preview-report-profile'

export function previewPreferences(): PreferenceSnapshot {
  const stored = sessionStorage.getItem(settingsKey)
  if (!stored) return { revision: 0, values: { ...defaultPreferences, ...previewDefaultDirectories } }
  const snapshot = JSON.parse(stored) as PreferenceSnapshot
  return { ...snapshot, values: { ...defaultPreferences, ...previewDefaultDirectories, ...snapshot.values } }
}

export function savePreviewPreferences(input: SettingsOperations['controller/settings/update'][0]): PreferenceSnapshot {
  const current = previewPreferences()
  if (input.expectedRevision !== current.revision) throw new Error('设置已更新，请重新读取')
  const values = { ...input.values, ultra: false }
  for (const field of Object.keys(previewDefaultDirectories) as DirectoryField[]) {
    values[field] = values[field].trim() || previewDefaultDirectories[field]
  }
  const result = { revision: current.revision + 1, values }
  sessionStorage.setItem(settingsKey, JSON.stringify(result))
  return result
}

function readTitles(): Record<string, string> {
  return JSON.parse(sessionStorage.getItem(titlesKey) || '{}') as Record<string, string>
}

export function previewLibrary(): DramaLibrary {
  const base = exampleDramaLibrary(previewPreferences().values.workDir)
  const titles = readTitles()
  for (const drama of base.dramas) drama.outputTitle = titles[drama.id] ?? ''
  return base
}

export function previewDrama(input: MediaOperations['controller/media/getDrama'][0]): DramaDetail | null {
  const { directory, dramas } = previewLibrary()
  const drama = dramas.find(({ id }) => id === input.id)
  if (!drama) return null
  const outputs = drama.id === 'demo-drama-1'
    ? [{ id: 'preview-' + drama.id, name: drama.outputTitle || drama.name, sourceName: drama.name, episodes: drama.episodes.slice(0, 4) }] : []
  return { directory, drama, outputs, checkedAt: new Date().toISOString() }
}

export function previewProductionRuns(): ProductionRun[] {
  const detail = previewDrama({ id: 'demo-drama-1' })
  if (!detail?.outputs[0]) return []
  const { drama, outputs: [output] } = detail
  return [{
    id: 'preview-transcode', kind: 'transcode', state: 'partial', updatedAt: '2026-01-02T10:00:00Z',
    dramas: [{
      id: drama.id, name: drama.outputTitle || drama.name, draftInputId: output.id, state: 'partial',
      episodes: [
        ...output.episodes.map(({ name }) => ({ name, state: 'succeeded' as const })),
        { name: '第05集.mp4', state: 'failed', message: '转码中断，请使用当前设置重新转码' },
      ],
    }],
  }]
}

export function savePreviewTitle(input: MediaOperations['controller/media/saveDramaTitle'][0]): true {
  const titles = readTitles()
  titles[input.id] = input.outputTitle
  sessionStorage.setItem(titlesKey, JSON.stringify(titles))
  return true
}

export function previewReportProfile(): ReportProfile {
  return JSON.parse(sessionStorage.getItem(reportKey) || '{"revision":0,"subject":"","seal":null,"signature":null}') as ReportProfile
}

export function savePreviewReportProfile(input: SettingsOperations['controller/settings/updateReportProfile'][0]): ReportProfile {
  const profile = previewReportProfile()
  if (input.expectedRevision !== profile.revision) throw new Error('资料已更新，请重新读取')
  if (input.subject !== undefined) profile.subject = input.subject.trim()
  if (input.image) {
    const bytes = input.image.png
    let binary = ''
    if (bytes) for (const byte of bytes) binary += String.fromCharCode(byte)
    profile[input.image.slot] = bytes ? 'data:image/png;base64,' + btoa(binary) : null
  }
  profile.revision++
  sessionStorage.setItem(reportKey, JSON.stringify(profile))
  return profile
}
