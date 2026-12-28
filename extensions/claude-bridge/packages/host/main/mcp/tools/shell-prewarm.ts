// Starts the one-time work of the first Bash/PowerShell/Grep call when a Bridge
// session connects instead of inside that call: the shell snapshot (an
// interactive login bash, ~1 s on Windows), the bash/pwsh/rg lookups and the
// plugin PATH. The first tool call then costs what every later one costs.
import { disposeWarmShells } from './warm-shell'
import { disposeShellSnapshot, getOrCreateSnapshot } from './shell-snapshot'
import { ripgrepPath } from './ripgrep-path'
import { listEnabledPluginBinDirs } from '../../plugins/enabled'
import { findBashExecutable, findPowerShellExecutable } from '../../utils/command-runtime'
import { disposeWarmSearch } from './warm-search'
import { bashMayStartAhead, prepareWindowsJobRunner } from './windows-job-runner'

let started: Promise<void> | null = null
let generation = 0

export function prewarmShellTools(): Promise<void> {
  const current = generation
  started ??= (async () => {
    await Promise.allSettled([
      Promise.all([findBashExecutable(), prepareWindowsJobRunner()]).then(([bash]) =>
        current === generation && bashMayStartAhead() ? getOrCreateSnapshot(bash) : null),
      process.platform === 'win32' ? findPowerShellExecutable() : Promise.resolve(),
      ripgrepPath(),
      listEnabledPluginBinDirs(),
    ])
  })()
  return started
}

/** Shared by extension deactivation and the embeddable workspace backend. */
export function disposeShellTools(): void {
  generation++
  started = null
  disposeWarmSearch()
  disposeWarmShells()
  void disposeShellSnapshot()
}
