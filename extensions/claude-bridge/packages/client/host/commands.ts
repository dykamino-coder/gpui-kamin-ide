import type { ClientMessage } from '../session/client-frames.js'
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

/** Where the view's changes go: the tab's page events of the Commands view. */
export interface CommandsPublisher<R extends CommandRow> {
  (channel: 'commands:snapshot', snapshot: CommandSnapshotOf<R>): void
  (channel: 'commands:output', result: { id: string; output: string }): void
}

/** The tab's local background shells. */
export interface LocalShells<R extends CommandRow, S extends { id: string; hiddenFromCommands?: boolean }> {
  snapshot(includeOutput: boolean, id?: string): (S & { output?: string })[]
  /** Calls back on every change of this tab's shells; returns the unsubscribe. */
  onChange(listener: () => void): () => void
  stop(id: string): void
  clearCompleted(): void
  row(shell: S): R
}

// Snapshots remain valid until a connection reset; execution changes publish events.
const KEPT_ON_CLEAR = ['running', 'stopping', 'disconnected', 'indeterminate']

export class TabCommands<R extends CommandRow, S extends { id: string; hiddenFromCommands?: boolean }> {
  private remote?: CommandSnapshotOf<R> | undefined
  private published?: CommandSnapshotOf<R> | undefined
  private sessionId = ''
  private readonly offShells: () => void

  /** `publish` gets every change: a local shell that starts, ends or stops, a
   *  server snapshot. Local changes also notify the server. */
  constructor(
    private readonly shells: LocalShells<R, S>,
    private readonly publish: CommandsPublisher<R>,
    private readonly ask: () => void = () => {},
  ) {
    this.offShells = shells.onChange(() => { this.list(this.sessionId); this.ask() })
  }

  receive(snapshot: CommandSnapshotOf<R>): void {
    this.remote = snapshot
    this.list(snapshot.sessionId)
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
    if (typeof msg.id === 'string' && typeof msg.output === 'string') this.publish('commands:output', { id: msg.id, output: msg.output })
    return true
  }

  /** The view's action: list (`id` 'refresh' after mount), clear, or stop/output of a row. */
  action(action: 'list' | 'stop' | 'output' | 'clear', id: string, sessionId: string, send: (frame: ClientMessage) => void): void {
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
    const shells = this.shells.snapshot(false)
    const serverAvailable = this.remote?.sessionId === sessionId
    const localIds = serverAvailable && shells.length ? new Set(shells.map((s) => s.id)) : undefined
    const commands: R[] = serverAvailable ? this.remote!.commands.filter((c) => !localIds?.has(c.id)) : []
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
      this.remote = {
        ...this.remote,
        commands: this.remote.commands.filter((c) => KEPT_ON_CLEAR.includes(c.status)),
      }
  }

  localAction(action: 'stop' | 'output', id: string): boolean {
    const shell = this.shells.snapshot(action === 'output', id).find((s) => s.id === id)
    if (!shell) return false
    if (action === 'stop') this.shells.stop(id)
    else this.publish('commands:output', { id, output: shell.output ?? '' })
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
