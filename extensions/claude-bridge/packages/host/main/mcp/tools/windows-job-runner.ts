// Finds the Windows job runner (`kamin-jobrun.exe`, crates/jobrun). A command
// started through it lives in its own Job Object: ending the runner ends every
// process of the command, including MSYS children whose Windows parent has
// already exited and which `taskkill /T` therefore cannot find (INC-2026-0096).
import { execFile, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

const RUNNER = 'kamin-jobrun.exe'

export interface RunnerProbe {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  /** The extension host executable: `<install>\runtime\kaminhost.exe`. */
  execPath: string
  exists: (path: string) => boolean
  /** True when `<runner> --probe` exits 0: a Job Object can be set up here. */
  works: (runner: string) => boolean
}

function installedRunner(probe: Omit<RunnerProbe, 'works'>): string | undefined {
  if (probe.platform !== 'win32') return undefined
  const hostDir = dirname(probe.execPath)
  const candidates = [
    probe.env.KAMIN_JOBRUN_EXE,
    join(hostDir, '..', RUNNER),
    join(hostDir, RUNNER),
  ]
  return candidates.find((candidate) => candidate && probe.exists(candidate))
}

/** The runner to use, or null when this host has none that works. */
export function findWindowsJobRunner(probe: RunnerProbe): string | null {
  const runner = installedRunner(probe)
  return runner && probe.works(runner) ? runner : null
}

const PROBE = ['--probe']
const PROBE_OPTIONS = { windowsHide: true, timeout: 5000 }

function works(runner: string): boolean {
  try {
    return spawnSync(runner, PROBE, PROBE_OPTIONS).status === 0
  } catch {
    return false
  }
}

const here = (): Omit<RunnerProbe, 'works'> =>
  ({ platform: process.platform, env: process.env, execPath: process.execPath, exists: existsSync })

let cached: string | null | undefined

/** Tries the runner beside other work. A virus scanner can hold its first start
 *  for a while, and `windowsJobRunner()` would stop every chat for that time. */
export async function prepareWindowsJobRunner(): Promise<void> {
  const runner = cached === undefined ? installedRunner(here()) : undefined
  if (!runner) return
  const works = await new Promise<boolean>((resolve) => { execFile(runner, PROBE, PROBE_OPTIONS, (error) => resolve(!error)) })
  cached ??= works ? runner : null
}

/** Resolved once per extension host: the install does not change under it. */
export function windowsJobRunner(): string | null {
  if (cached !== undefined) return cached
  cached = findWindowsJobRunner({ ...here(), works })
  return cached
}

/** May a Bash be started before a command needs it? The launcher of Git Bash
 *  creates the real shell suspended. A host that dies at that moment takes the
 *  launcher with it, and the shell stays for ever, holding its folder. Only
 *  the job of the runner ends both. */
export function bashMayStartAhead(): boolean {
  return process.platform !== 'win32' || windowsJobRunner() !== null
}
