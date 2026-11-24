import { execFile } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { DeviceProfile } from '../../shared/licensing'

const exec = promisify(execFile)
const dmiPath = '/sys/class/dmi/id'
const missingFirmwareValues = new Set([
  'UNKNOWN', 'NONE', 'NA', 'NOTAPPLICABLE', 'NOTSPECIFIED', 'DEFAULTSTRING',
  'TOBEFILLEDBYOEM', 'SYSTEMSERIALNUMBER', 'BASEBOARDSERIALNUMBER', '0123456789', '123456789',
])
const virtualPciVendors = new Set(['1234', '1414', '15AD', '1AB8', '1AF4', '1B36', '5853', '80EE'])
const virtualGraphics = /\b(?:virtual|vmware|virtualbox|virtio|qxl|hyper-v|todesk|spacedesk|citrix|parsec|indirect display|remote display|basic render)\b|虚拟|遠端顯示|远程显示/i
const windowsEditions = new Map([
  ['home', '家庭版'],
  ['home single language', '家庭单语言版'],
  ['pro', '专业版'],
  ['pro education', '专业教育版'],
  ['pro for workstations', '专业工作站版'],
  ['enterprise', '企业版'],
  ['enterprise ltsc', '企业版 LTSC'],
  ['education', '教育版'],
])

interface Firmware {
  Manufacturer?: unknown
  Product?: unknown
  Version?: unknown
  Serial?: unknown
  UUID?: unknown
  Graphics?: unknown
  OS?: unknown
  OSCaption?: unknown
  CPUArchitecture?: unknown
  OSAddressWidth?: unknown
}

async function readWindowsBoard(): Promise<Firmware> {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', `
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $board = Get-CimInstance -ClassName Win32_BaseBoard -ErrorAction SilentlyContinue | Select-Object -First 1
    $system = Get-CimInstance -ClassName Win32_ComputerSystemProduct -ErrorAction SilentlyContinue | Select-Object -First 1
    $os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction SilentlyContinue | Select-Object -First 1
    $cpu = Get-CimInstance -ClassName Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
    $gpu = @(Get-CimInstance -ClassName Win32_VideoController -ErrorAction SilentlyContinue | Select-Object Name, PNPDeviceID)
    @{ Manufacturer = $board.Manufacturer; Product = $board.Product; Version = $board.Version;
       Serial = $board.SerialNumber; UUID = $system.UUID; Graphics = $gpu;
       OS = "$($os.Caption) $($os.Version)"; OSCaption = $os.Caption;
       CPUArchitecture = $cpu.Architecture; OSAddressWidth = $cpu.AddressWidth } | ConvertTo-Json -Compress
  `], { windowsHide: true, encoding: 'utf8', timeout: 7500, maxBuffer: 32 * 1024 })
  return JSON.parse(stdout) as Firmware
}

async function readLinuxBoard(): Promise<Firmware> {
  const read = (field: string) => readFile(path.join(dmiPath, field), 'utf8').catch(() => '')
  const [Manufacturer, Product, Version, Serial, UUID] = await Promise.all([
    read('board_vendor'), read('board_name'), read('board_version'), read('board_serial'), read('product_uuid'),
  ])
  return { Manufacturer, Product, Version, Serial, UUID }
}

export async function readBoardFirmware(): Promise<Firmware | undefined> {
  if (process.platform === 'win32') return readWindowsBoard().catch(() => undefined)
  if (process.platform === 'linux') return readLinuxBoard()
}

function field(value: unknown): string {
  if (typeof value !== 'string') return ''
  const cleaned = value.replace(/\p{Cc}/gu, ' ').trim().replace(/\s+/g, ' ')
  const comparable = cleaned.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')
  if (!comparable || missingFirmwareValues.has(comparable) || /^0+$|^F+$/i.test(comparable)) return ''
  return Array.from(cleaned).slice(0, 120).join('')
}

function physicalGpuModels(graphics: unknown): string[] {
  if (!Array.isArray(graphics)) return []
  const models = new Set<string>()
  for (const adapter of graphics) {
    const name = field(adapter?.Name)
    const id = typeof adapter?.PNPDeviceID === 'string' ? adapter.PNPDeviceID.toUpperCase() : ''
    const pciVendor = /^PCI\\VEN_((?!0000|FFFF)[0-9A-F]{4})&DEV_[0-9A-F]{4}(?:[&\\]|$)/.exec(id)?.[1]
    // Snapdragon exposes its integrated Adreno GPU as an ACPI device.
    const qualcommGpu = /^ACPI\\(?:VEN_QCOM&DEV_|QCOM)[0-9A-F]{4}(?:[&\\]|$)/.test(id) && /\badreno\b/i.test(name)
    if (name && !virtualGraphics.test(name) && (qualcommGpu || (pciVendor && !virtualPciVendors.has(pciVendor)))) models.add(name)
  }
  return [...models].slice(0, 8)
}

function systemArchitecture(firmware: Firmware): string {
  switch (firmware.CPUArchitecture) {
    case 0: return 'x86'
    case 5: return 'arm'
    case 6: return 'ia64'
    case 9: return firmware.OSAddressWidth === 32 ? 'x86' : 'x64'
    case 12: return firmware.OSAddressWidth === 32 ? 'arm' : 'arm64'
  }
  const machine = os.machine().toLowerCase()
  if (machine === 'amd64' || machine === 'x86_64') return 'x64'
  if (machine === 'aarch64') return 'arm64'
  if (/^i[3-6]86$/.test(machine) || machine === 'ia32') return 'x86'
  return field(machine) || process.arch
}

function systemSummary(firmware: Firmware, architecture: string): string {
  const caption = field(firmware.OSCaption).replace(/^Microsoft\s+/i, '')
  const windows = /^(Windows (?:Server(?: \d{4})?|\d+(?:\.\d+)?|Vista|XP))\b\s*(.*)$/i.exec(caption)
  if (windows) {
    const [, release, edition = ''] = windows
    const isNEdition = / N$/i.test(edition)
    const translated = windowsEditions.get(edition.toLowerCase().replace(/ n$/, ''))
    const displayEdition = translated && isNEdition ? `${translated} N` : translated || edition
    return [release, architecture, displayEdition].filter(Boolean).join(' ')
  }
  return [caption || field(os.version()) || os.release(), architecture].join(' ')
}

export function makeDeviceProfile(firmware: Firmware, salt: Buffer): DeviceProfile | undefined {
  const board_manufacturer = field(firmware.Manufacturer)
  const board_model = field(firmware.Product)
  const board_version = field(firmware.Version)
  const serial = field(firmware.Serial)
  const systemId = field(firmware.UUID)
  const validSystemId = /^[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i.test(systemId) ? systemId : ''
  const identity = serial || validSystemId || board_model
  if (!identity || salt.length !== 32) return
  const code_source = serial ? 'board_serial' : validSystemId ? 'system_uuid' : 'board_model'
  const material = JSON.stringify(['drama/device-code:v1', code_source, board_manufacturer, board_model, identity].map(value => value.toUpperCase()))
  const digest = createHmac('sha256', salt).update(material).digest('hex').slice(0, 24).toUpperCase()
  const device_code = 'MB-' + [digest.slice(0, 6), digest.slice(6, 12), digest.slice(12, 18), digest.slice(18, 24)].join('-')
  const processors = os.cpus()
  const architecture = systemArchitecture(firmware)
  return { device_code, code_source, board_manufacturer, board_model, board_version, system: {
    cpu_model: field(processors[0]?.model), logical_processors: processors.length, memory_bytes: os.totalmem(),
    gpu_models: physicalGpuModels(firmware.Graphics), gpu_hardware_only: true,
    os_version: field(firmware.OS) || field(os.version()) || os.release(), architecture,
    os_summary: Array.from(systemSummary(firmware, architecture)).slice(0, 80).join('').trimEnd(),
  } }
}
