// Merge server tasks with the tab's authoritative local legacy shell registry.
import { isDeepStrictEqual } from 'node:util'
import { shellCommand, type CommandSnapshot } from '../../shared/commands'
import {
  localBackgroundShellSnapshot,
  onLocalShellChange,
  stopLocalBackgroundShell,
  clearLocalCompletedShells,
} from '../mcp/tools/shell'

// The server answers each of its own `commands:request` rounds with a snapshot:
// every second while something runs, every 10 s when idle. A snapshot younger
// than SERVER_FRESH_MS therefore means the server still serves this session.
const SERVER_FRESH_MS = 15_000
// Ask the server explicitly only when its own rounds have not refreshed us.
const SERVER_ASK_AFTER_MS = 12_000

export class ClientCommands {
  private remote?: { snapshot: CommandSnapshot; at: number }
  private published?: CommandSnapshot
  private sessionId = ''
  private stale?: ReturnType<typeof setTimeout>
  private readonly offShells: () => void

  /** Every change is published here, so the view never polls: a local shell
   *  that starts, ends or stops, a server snapshot, and that snapshot going
   *  stale (then `ask` requests a fresh one). */
  constructor(
    private readonly tabId: string,
    private readonly publish: (event: string, value: unknown) => void,
    private readonly ask: () => void = () => {},
  ) {
    this.offShells = onLocalShellChange((tab) => {
      if (tab === this.tabId) this.list(this.sessionId)
    })
  }

  receive(snapshot: CommandSnapshot): void {
    this.remote = { snapshot, at: Date.now() }
    this.list(snapshot.sessionId)
    if (this.stale) clearTimeout(this.stale)
    this.stale = setTimeout(() => {
      this.stale = undefined
      this.list(this.sessionId)
      this.ask()
    }, SERVER_FRESH_MS)
    this.stale.unref?.()
  }

  reset(): void {
    if (this.stale) clearTimeout(this.stale)
    this.stale = undefined
    this.sessionId = ''
    this.remote = undefined
    this.published = undefined
  }

  dispose(): void {
    this.offShells()
    this.reset()
  }

  /** Whether a `commands:list` request is worth sending: the server's own
   *  rounds keep the snapshot fresh, so an idle chat sends none. */
  needsServerList(sessionId: string): boolean {
    return this.remote?.snapshot.sessionId !== sessionId || Date.now() - this.remote.at > SERVER_ASK_AFTER_MS
  }

  /** Publish the merged snapshot when it differs from the last one published,
   *  or always with `force` (a view that just mounted has none). */
  list(sessionId: string, force = false): void {
    this.sessionId = sessionId
    const shells = localBackgroundShellSnapshot(this.tabId, false)
    const serverAvailable = this.remote?.snapshot.sessionId === sessionId && Date.now() - this.remote.at < SERVER_FRESH_MS
    const localIds = serverAvailable && shells.length ? new Set(shells.map(s => s.id)) : undefined
    const commands: CommandSnapshot['commands'] = serverAvailable
      ? this.remote!.snapshot.commands.filter((c) => !localIds?.has(c.id))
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
      this.remote.snapshot = {
        ...this.remote.snapshot,
        commands: this.remote.snapshot.commands.filter((c) =>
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
