// The tab's Commands view (@kamin/bridge-client TabCommands) over this host's local shells.
import { TabCommands, type CommandsPublisher } from '@kamin/bridge-client/host'
import { shellCommand, type RunningCommand, type ShellSnapshot } from '../../shared/commands'
import { localBackgroundShellSnapshot, onLocalShellChange, stopLocalBackgroundShell, clearLocalCompletedShells } from '../mcp/tools/shell-background-panel'

export class ClientCommands extends TabCommands<RunningCommand, ShellSnapshot> {
  constructor(tabId: string, publish: CommandsPublisher<RunningCommand>, ask: () => void = () => {}) {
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
