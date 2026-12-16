// Merge server tasks with the tab's authoritative local legacy shell registry.
import { isDeepStrictEqual } from 'node:util'
import { shellCommand, type CommandSnapshot } from '../../shared/commands'
import {
  localBackgroundShellSnapshot,
  onLocalShellChange,
  stopLocalBackgroundShell,
  clearLocalCompletedShells,
} from '../mcp/tools/shell'

export class ClientCommands {
  private remote?: CommandSnapshot
  private published?: CommandSnapshot
  private sessionId = ''
  private readonly offShells: () => void

  /** Execution changes publish immediately; connection loss resets the remote
   *  snapshot. An unchanged snapshot remains valid while connected. */
  constructor(
    private readonly tabId: string,
    private readonly publish: (event: string, value: unknown) => void,
    private readonly ask: () => void = () => {},
  ) {
    this.offShells = onLocalShellChange((tab) => {
      if (tab !== this.tabId) return
      this.list(this.sessionId)
      this.ask()
    })
  }

  receive(snapshot: CommandSnapshot): void {
    this.remote = snapshot
    this.list(snapshot.sessionId)
  }

  reset(): void {
    this.sessionId = ''
    this.remote = undefined
    this.published = undefined
  }

  dispose(): void {
    this.offShells()
    this.reset()
  }

  /** A new view needs a snapshot only when this connection has none. */
  needsServerList(sessionId: string): boolean {
    return this.remote?.sessionId !== sessionId
  }

  /** Publish the merged snapshot when it differs from the last one published,
   *  or always with `force` (a view that just mounted has none). */
  list(sessionId: string, force = false): void {
    this.sessionId = sessionId
    const shells = localBackgroundShellSnapshot(this.tabId, false)
    const serverAvailable = this.remote?.sessionId === sessionId
    const localIds = serverAvailable && shells.length ? new Set(shells.map(s => s.id)) : undefined
    const commands: CommandSnapshot['commands'] = serverAvailable
      ? this.remote!.commands.filter((c) => !localIds?.has(c.id))
      : []
    for (const shell of shells) {
      if (!shell.hiddenFromCommands) commands.push(shellCommand(shell))
    }
    commands.sort((a, b) => Number(b.background) - Number(a.background) || a.startedAt - b.startedAt)
    const snapshot = { sessionId, commands, serverAvailable } satisfies CommandSnapshot
    if (!force && isDeepStrictEqual(snapshot, this.published)) return
    this.published = snapshot
    this.publish('commands:snapshot', snapshot)
  }

  clear(): void {
    clearLocalCompletedShells(this.tabId)
    if (this.remote)
      this.remote = {
        ...this.remote,
        commands: this.remote.commands.filter((c) =>
          ['running', 'stopping', 'disconnected', 'indeterminate'].includes(c.status),
        ),
      }
  }

  localAction(action: 'stop' | 'output', id: string): boolean {
    const shell = localBackgroundShellSnapshot(this.tabId, action === 'output', id).find((s) => s.id === id)
    if (!shell) return false
    if (action === 'stop') void stopLocalBackgroundShell(this.tabId, id)
    else this.publish('commands:output', { id, output: shell.output })
    return true
  }
}
