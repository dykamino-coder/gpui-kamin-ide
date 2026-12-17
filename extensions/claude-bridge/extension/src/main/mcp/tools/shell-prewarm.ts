// Starts the one-time work of the first Bash/PowerShell/Grep call when a Bridge
// session connects instead of inside that call: the shell snapshot (an
// interactive login bash, ~1 s on Windows), the bash/pwsh/rg lookups and the
// plugin PATH. The first tool call then costs what every later one costs.
import { disposeWarmShells } from '@kamin/bridge-host/main/mcp/tools/warm-shell'
import { disposeShellSnapshot, getOrCreateSnapshot } from '@kamin/bridge-host/main/mcp/tools/shell-snapshot'
import { ripgrepPath } from '@kamin/bridge-host/main/mcp/tools/ripgrep-path'
import { listEnabledPluginBinDirs } from '@kamin/bridge-host/main/plugin-helpers'
import { findBashExecutable, findPowerShellExecutable } from '@kamin/bridge-host/main/utils/command-runtime'
import { disposeWarmSearch } from '@kamin/bridge-host/main/mcp/tools/warm-search'

let started: Promise<void> | null = null
let generation = 0

export function prewarmShellTools(): Promise<void> {
  const current = generation
  started ??= (async () => {
    await Promise.allSettled([
      findBashExecutable().then(bash => current === generation ? getOrCreateSnapshot(bash) : null),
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
