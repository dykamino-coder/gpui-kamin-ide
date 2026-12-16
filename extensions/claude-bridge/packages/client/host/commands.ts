// The tab's Commands view: the server's tasks merged with the tab's own local
// shells (authoritative for what runs on this machine). Every change is
// published, so the view never polls.

/** One row of the Commands view (the host's command type extends it). */
export interface CommandRow {
  id: string
  status: string
  background: boolean
  startedAt: number
}

export interface CommandSnapshotOf<R extends CommandRow> {
  sessionId: string
  commands: R[]
  /** False when only local shells are known (an older or disconnected server). */
  serverAvailable?: boolean
}

/** The tab's local background shells. */
export interface LocalShells<R extends CommandRow, S extends { id: string; hiddenFromCommands?: boolean }> {
  snapshot(includeOutput: boolean, id?: string): (S & { output?: unknown })[]
  /** Calls back on every change of this tab's shells; returns the unsubscribe. */
  onChange(listener: () => void): () => void
  stop(id: string): void
  clearCompleted(): void
  row(shell: S): R
}

// The server answers each of its own `commands:request` rounds with a snapshot:
// every second while something runs, every 10 s when idle. A snapshot younger
// than SERVER_FRESH_MS therefore means the server still serves this session.
const SERVER_FRESH_MS = 15_000
// Ask the server explicitly only when its own rounds have not refreshed us.
const SERVER_ASK_AFTER_MS = 12_000
const KEPT_ON_CLEAR = ['running', 'stopping', 'disconnected', 'indeterminate']

export class TabCommands<R extends CommandRow, S extends { id: string; hiddenFromCommands?: boolean }> {
  private remote?: { snapshot: CommandSnapshotOf<R>; at: number } | undefined
  private published?: CommandSnapshotOf<R> | undefined
  private sessionId = ''
  private stale?: ReturnType<typeof setTimeout>
  private readonly offShells: () => void

  /** `publish` gets every change: a local shell that starts, ends or stops, a
   *  server snapshot, and that snapshot going stale (then `ask` requests a fresh one). */
  constructor(
    private readonly shells: LocalShells<R, S>,
    private readonly publish: (event: string, value: unknown) => void,
    private readonly ask: () => void = () => {},
  ) {
    this.offShells = shells.onChange(() => this.list(this.sessionId))
  }

  receive(snapshot: CommandSnapshotOf<R>): void {
    this.remote = { snapshot, at: Date.now() }
    this.list(snapshot.sessionId)
    if (this.stale) clearTimeout(this.stale)
    this.stale = setTimeout(() => {
      this.stale = undefined
      this.list(this.sessionId)
      this.ask()
    }, SERVER_FRESH_MS)
    ;(this.stale as { unref?: () => void }).unref?.()
  }

  /** `commands:snapshot` and `commands:output`; true when the frame was the view's. */
  receiveFrame(frame: { type: string }, sessionId: string | undefined): boolean {
    const msg = frame as { type: string; [field: string]: unknown }
    if (msg.type === 'commands:snapshot') {
      const snapshot = msg.snapshot as CommandSnapshotOf<R>
      if (snapshot.sessionId === sessionId) this.receive(snapshot)
      return true
    }
    if (msg.type !== 'commands:output') return false
    this.publish('commands:output', { id: msg.id, output: msg.output })
    return true
  }

  /** The view's action: list (`id` 'refresh' after mount), clear, or stop/output of a row. */
  action(action: 'list' | 'stop' | 'output' | 'clear', id: string, sessionId: string, send: (frame: { type: string; id?: string }) => void): void {
    if (action === 'list') {
      // A view that just mounted needs the snapshot even when nothing changed.
      this.list(sessionId, id === 'refresh')
      if (this.needsServerList(sessionId)) send({ type: 'commands:list' })
    } else if (action === 'clear') {
      this.clear()
      this.list(sessionId)
      send({ type: 'commands:clear' })
    } else if (!this.localAction(action, id)) send({ type: action === 'stop' ? 'commands:stop' : 'commands:output', id })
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
    const shells = this.shells.snapshot(false)
    const serverAvailable = this.remote?.snapshot.sessionId === sessionId && Date.now() - this.remote.at < SERVER_FRESH_MS
    const localIds = serverAvailable && shells.length ? new Set(shells.map((s) => s.id)) : undefined
    const commands: R[] = serverAvailable ? this.remote!.snapshot.commands.filter((c) => !localIds?.has(c.id)) : []
    for (const shell of shells) if (!shell.hiddenFromCommands) commands.push(this.shells.row(shell))
    commands.sort((a, b) => Number(b.background) - Number(a.background) || a.startedAt - b.startedAt)
    const snapshot: CommandSnapshotOf<R> = { sessionId, commands, serverAvailable }
    if (!force && sameData(snapshot, this.published)) return
    this.published = snapshot
    this.publish('commands:snapshot', snapshot)
  }

  clear(): void {
    this.shells.clearCompleted()
    if (this.remote)
      this.remote.snapshot = {
        ...this.remote.snapshot,
        commands: this.remote.snapshot.commands.filter((c) => KEPT_ON_CLEAR.includes(c.status)),
      }
  }

  localAction(action: 'stop' | 'output', id: string): boolean {
    const shell = this.shells.snapshot(action === 'output', id).find((s) => s.id === id)
    if (!shell) return false
    if (action === 'stop') this.shells.stop(id)
    else this.publish('commands:output', { id, output: shell.output })
    return true
  }
}

/** Deep equality of plain data (what a snapshot is): own keys, arrays, primitives. */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  const recordA = a as Record<string, unknown>
  const recordB = b as Record<string, unknown>
  return keysA.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameData(recordA[key], recordB[key]))
}
