import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { dialog, ipcMain } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { DraftTarget } from '../../shared/production'
import type { IPCResult } from '../../shared/settings'
import { defaultDirectory, directoryOverride, getPreferences, isAbsoluteDirectoryInput, savePreferences, selectableDirectory } from './settings-store'
import { detectDraftDirectory } from './jianying-directory'

type Installation = Pick<DraftTarget, 'executable' | 'version'>
const undetected: Installation = { executable: null, version: null }

// The root launcher can lack version metadata. Prefer an actual running or versioned build.
const detectScript = String.raw`
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$appPaths = @(
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\JianyingPro.exe',
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\JianyingPro.exe',
  'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\JianyingPro.exe'
)
$registered = @(foreach ($key in $appPaths) {
  $item = Get-Item -LiteralPath $key -ErrorAction SilentlyContinue
  if ($item) { $item.GetValue('') }
})
$uninstall = @(
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
$installed = @(Get-ItemProperty -Path $uninstall -ErrorAction SilentlyContinue |
  Where-Object { $_.DisplayName -match '^(剪映专业版|JianyingPro)' })
$roots = @(
  if ($env:LOCALAPPDATA) {
    Join-Path $env:LOCALAPPDATA 'JianyingPro\Apps'
    Join-Path $env:LOCALAPPDATA 'Programs\JianyingPro'
  }
  foreach ($base in @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))) {
    if ($base) { Join-Path $base 'JianyingPro' }
  }
  foreach ($exe in $registered) {
    if ($exe) { Split-Path -Path $exe -Parent }
  }
  foreach ($item in $installed) {
    if ($item.InstallLocation) { $item.InstallLocation }
  }
)
$candidates = @(
  Get-Process -Name JianyingPro -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }
  foreach ($root in ($roots | Where-Object { $_ } | Select-Object -Unique)) {
    foreach ($folder in @($root, (Join-Path $root 'Apps'))) {
      Get-ChildItem -LiteralPath $folder -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^\d+\.\d+\.\d+(\.\d+)?$' } |
        Sort-Object { [version]$_.Name } -Descending |
        ForEach-Object { Join-Path $_.FullName 'JianyingPro.exe' }
      Join-Path $folder 'JianyingPro.exe'
    }
  }
  $registered
)
foreach ($candidate in ($candidates | Where-Object { $_ } | Select-Object -Unique)) {
  $exe = Get-Item -LiteralPath $candidate -ErrorAction SilentlyContinue
  if ($exe -is [System.IO.FileInfo] -and $exe.Name -eq 'JianyingPro.exe') {
    $version = $exe.VersionInfo.FileVersion
    if (!$version) { $version = $exe.VersionInfo.ProductVersion }
    if (!$version -and $exe.Directory.Name -match '^\d+\.\d+\.\d+(\.\d+)?$') { $version = $exe.Directory.Name }
    if ($version -or !$fallback) { $fallback = @{ executable = $exe.FullName; version = $version } }
    if ($version) { break }
  }
}
if ($fallback) { $fallback | ConvertTo-Json -Compress }
`

export async function detectJianyingInstallation(): Promise<Installation> {
  if (process.platform !== 'win32') return undetected
  try {
    const encoded = Buffer.from(detectScript, 'utf16le').toString('base64')
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const { stdout } = await promisify(execFile)(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { timeout: 8000, windowsHide: true, encoding: 'utf8' })
    const found = JSON.parse(stdout.trim()) as Partial<Installation>
    return {
      executable: typeof found.executable === 'string' ? found.executable : null,
      version: typeof found.version === 'string' && found.version.trim() ? found.version.trim() : null,
    }
  } catch {
    return undetected
  }
}

async function directoryExists(directory: string): Promise<boolean> {
  return isAbsoluteDirectoryInput(directory) && (await stat(directory).catch(() => undefined))?.isDirectory() === true
}

export async function resolveDraftTarget(installation: Installation, configured: string, localAppData?: string): Promise<DraftTarget> {
  const directory = configured || detectDraftDirectory(localAppData)
  return {
    ...installation,
    directory,
    directorySource: configured ? 'configured' : directory ? 'detected' : null,
    directoryExists: configured ? await directoryExists(configured) : !!directory,
  }
}

export function registerJianyingIpc(window: BrowserWindow): void {
  let installation = detectJianyingInstallation()
  const readTarget = async (): Promise<DraftTarget> => {
    const target = await resolveDraftTarget(await installation, directoryOverride('draftDir'))
    if (target.directory) return target
    return { ...target, directory: defaultDirectory('draftDir'), directoryExists: true, directorySource: 'default' }
  }
  // Start discovery with the desktop window, independently of navigation to the draft page.
  void readTarget().catch(() => undefined)
  const channels = ['controller/jianying/getTarget', 'controller/jianying/rescanTarget', 'controller/jianying/pickDraftDirectory'] as const
  const actions: Record<(typeof channels)[number], () => Promise<DraftTarget | null>> = {
    'controller/jianying/getTarget': readTarget,
    'controller/jianying/rescanTarget': () => {
      installation = detectJianyingInstallation()
      return readTarget()
    },
    'controller/jianying/pickDraftDirectory': async () => {
      const current = await readTarget()
      const result = await dialog.showOpenDialog(window, {
        title: '选择剪映草稿目录',
        defaultPath: selectableDirectory(current.directory),
        properties: ['openDirectory', 'createDirectory'],
      })
      const directory = result.filePaths[0]
      if (result.canceled || !directory) return null
      const settings = getPreferences()
      await savePreferences({ expectedRevision: settings.revision, values: { ...settings.values, draftDir: directory } })
      return readTarget()
    },
  }
  for (const channel of channels) {
    ipcMain.handle(channel, async (event: IpcMainInvokeEvent): Promise<IPCResult<DraftTarget | null>> => {
      const request_id = randomUUID()
      if (window.isDestroyed() || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
        return { request_id, error: { message: '该窗口无权访问剪映目录' } }
      }
      try {
        return { request_id, data: await actions[channel]() }
      } catch (error) {
        return { request_id, error: { message: error instanceof Error ? error.message : '剪映环境检测失败' } }
      }
    })
  }
  window.once('closed', () => channels.forEach((channel) => ipcMain.removeHandler(channel)))
}
