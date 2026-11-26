import { execFileSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { Arch } from 'builder-util'

export default function prepareScriptRuntime({ arch, packager }) {
  if (arch !== Arch.x64) return
  const python = process.env.DRAMA_BUILD_PYTHON?.trim() || 'python'
  execFileSync(python, [path.join(packager.projectDir, 'scripts', 'prepare-script-runtime.py')], {
    cwd: packager.projectDir,
    stdio: 'inherit',
    windowsHide: true,
  })
}
