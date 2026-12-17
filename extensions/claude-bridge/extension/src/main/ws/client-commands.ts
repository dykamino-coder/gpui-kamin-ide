// The tab's Commands view (@kamin/bridge-client TabCommands) over this host's local shells.
import { TabCommands } from '@kamin/bridge-client/host'
import { shellCommand, type RunningCommand, type ShellSnapshot } from '@kamin/bridge-host/shared/commands'
import {
  localBackgroundShellSnapshot,
  onLocalShellChange,
  stopLocalBackgroundShell,
  clearLocalCompletedShells,
} from '../mcp/tools/shell'

export class ClientCommands extends TabCommands<RunningCommand, ShellSnapshot> {
  constructor(tabId: string, publish: (event: string, value: unknown) => void, ask: () => void = () => {}) {
    super(
      {
        snapshot: (...query) => localBackgroundShellSnapshot(tabId, ...query),
        onChange: (listener) => onLocalShellChange((tab) => tab === tabId && listener()),
        stop: (id) => void stopLocalBackgroundShell(tabId, id),
        clearCompleted: () => clearLocalCompletedShells(tabId),
        row: (shell) => shellCommand(shell),
      },
      publish,
      ask,
    )
  }
}
