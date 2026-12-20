import * as kaminide from 'kaminide'
import { spawn } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import type { SessionMenuResult } from '@kamin/bridge-contracts/session-menu'

// Resolve only the host-owned project. No command or path comes from the page.
export async function sessionMenu(id: string, action: unknown): Promise<SessionMenuResult> {
  const session = kaminide.sessions.all.find(s => s.id === id)
  if (!session) return { ok: false, error: 'Session no longer available.' }
  const cwd = kaminide.sessions.projects.find(p => p.id === session.projectId)?.folderPath
  if (action === 'state') return { ok: true, pinned: !!session.pinned, hasFolder: !!cwd }
  if (action === 'pin' || action === 'unpin') {
    const pinned = action === 'pin'
    const updated = await kaminide.sessions.updateSession(id, { pinned })
    return updated?.pinned === pinned ? { ok: true, pinned } : { ok: false, error: 'Could not update pinned state.' }
  }
  if (action !== 'terminal' && action !== 'explorer') return { ok: false, error: 'Unknown session action.' }
  if (!cwd || !isAbsolute(cwd)) return { ok: false, error: 'This session has no project folder.' }
  const windows = process.env.SystemRoot || 'C:\\Windows'
  const terminal = action === 'terminal'
  // A detached Windows process with ignored stdin reads EOF and quits.
  // Give the interactive shell its own console. The folder stays in cwd.
  const launchConsole = process.platform === 'win32' && terminal
  const [program, args]: [string, string[]] = process.platform === 'win32'
    ? terminal ? [join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
        '-NoProfile', '-NonInteractive', '-Command',
        'Start-Process -FilePath "$PSHOME\\powershell.exe" -ArgumentList "-NoProfile" -WorkingDirectory $PWD.ProviderPath -ErrorAction Stop',
      ]]
      : [join(windows, 'explorer.exe'), [cwd]]
    : process.platform === 'darwin' ? ['/usr/bin/open', terminal ? ['-a', 'Terminal', cwd] : [cwd]]
      : terminal ? ['x-terminal-emulator', []] : ['xdg-open', [cwd]]
  return new Promise<SessionMenuResult>(resolve => {
    const child = spawn(program, args, { cwd, detached: !launchConsole, windowsHide: launchConsole, stdio: 'ignore', shell: false })
    child.once('error', error => resolve({ ok: false, error: error.message }))
    if (launchConsole) {
      child.once('exit', code => resolve(code === 0 ? { ok: true } : { ok: false, error: 'Could not open PowerShell.' }))
      return
    }
    child.once('spawn', () => { child.unref(); resolve({ ok: true }) })
  })
}
