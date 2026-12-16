// What the administrator's dashboard socket receives: one numbered event
// stream, snapshots that name the revision they reflect, and one shared
// command-snapshot pass for every subscribed tab.
//
// Every broadcast event gets the next `seq`. A snapshot (the WS `init` and
// the REST session list) is read synchronously at the current revision, so it
// contains every event up to it and none after it. The client then applies
// only events newer than the list it shows, and asks for a new snapshot when
// it sees a gap (a slow socket skips broadcasts).

import type { PtySession } from '../types/pty'
import type { CommandSnapshot } from '../../shared/commands'
import { persistedContextTokens, ptySessionCounters } from '../dashboard/pty-session-counters'
import { registeredTimers } from '../utils/registered-timers'

const { clearInterval, setInterval } = registeredTimers('core.server.dashboard-feed')
let revision = 0
/** The seq of the newest broadcast event. */
export function dashboardRevision(): number {
  return revision
}
/** Give a broadcast event the next number of the dashboard stream. */
export function stampDashboardEvent<T extends object>(event: T): T & { seq: number } {
  return { ...event, seq: ++revision }
}

export interface InitDeps {
  sessions: () => readonly PtySession[]
  persisted?: (sessions: readonly PtySession[]) => Promise<ReadonlyMap<string, number>>
}

export interface DashboardSessionRow extends ReturnType<typeof ptySessionCounters> {
  id: string
  userName: string
  tokenId: string
  engine: string
  cwd: string
  state: string
  createdAt: string
  lastActivityAt: string
  mcpCallCount: number
  inputCount: number
  mcpInitialized: boolean
  mcpLastError: string | null | undefined
  sessionTitle: string | null
  cliConversationId: string | null
  model: string | null
}

function sessionRow(s: PtySession, persisted: ReadonlyMap<string, number>): DashboardSessionRow {
  return {
    id: s.id,
    userName: s.userName,
    tokenId: s.tokenId,
    engine: s.engine ?? 'claude',
    cwd: s.cwd,
    state: s.state,
    createdAt: s.createdAt.toISOString(),
    lastActivityAt: s.lastActivityAt.toISOString(),
    mcpCallCount: s.mcpCallCount,
    inputCount: s.inputCount,
    mcpInitialized: s.mcpInitialized,
    mcpLastError: s.mcpLastError,
    sessionTitle: s.sessionTitle ?? null,
    cliConversationId: s.cliConversationId ?? null,
    ...ptySessionCounters(s, persisted),
    model: s.model ?? null,
  }
}

export interface DashboardSnapshot {
  seq: number
  data: { ptySessions: DashboardSessionRow[] }
}

/** The session rows of a snapshot. The persisted-context lookup is async; the
 *  list is read after it and handed to `send` in the same synchronous step as
 *  the revision, so no event can be broadcast between the two. */
export async function buildDashboardInit(deps: InitDeps, send: (snapshot: DashboardSnapshot) => void): Promise<void> {
  const persisted = await (deps.persisted ?? persistedContextTokens)(deps.sessions())
  send({ seq: revision, data: { ptySessions: deps.sessions().map((s) => sessionRow(s, persisted)) } })
}

export interface FeedSocket {
  readonly readyState: number
  readonly bufferedAmount: number
  send(json: string): void
}

const OPEN = 1
const COMMANDS_MAX_BUFFERED = 1024 * 1024

export interface CommandFeedDeps {
  sessions: () => readonly PtySession[]
  snapshot: (session: PtySession) => Promise<CommandSnapshot>
  allowed: (token?: string) => Promise<boolean>
  intervalMs?: number
}

/** One pass over the sessions per tick, sent to every subscribed tab. */
export class CommandFeed {
  private readonly subscribers = new Map<FeedSocket, string | undefined>()
  private timer: ReturnType<typeof setInterval> | undefined
  private running: Promise<void> | undefined

  constructor(private readonly deps: CommandFeedDeps) {}

  get size(): number {
    return this.subscribers.size
  }

  subscribe(ws: FeedSocket, token: string | undefined): void {
    this.subscribers.set(ws, token)
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), this.deps.intervalMs ?? 1000)
      this.timer.unref?.()
    }
  }

  unsubscribe(ws: FeedSocket): void {
    this.subscribers.delete(ws)
    if (this.subscribers.size === 0) this.dispose()
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** Overlapping calls share the pass in progress. */
  tick(): Promise<void> {
    this.running ??= this.pass().finally(() => {
      this.running = undefined
    })
    return this.running
  }

  private async pass(): Promise<void> {
    const entries = [...this.subscribers]
    const verdicts = await Promise.all(entries.map(([, token]) => this.deps.allowed(token).catch(() => false)))
    const targets: FeedSocket[] = []
    entries.forEach(([ws, token], i) => {
      if (ws.readyState !== OPEN || !verdicts[i]) {
        // A tab whose session expired stops receiving until it subscribes again.
        if (this.subscribers.get(ws) === token) this.unsubscribe(ws)
        return
      }
      if (ws.bufferedAmount <= COMMANDS_MAX_BUFFERED) targets.push(ws)
    })
    if (targets.length === 0) return
    const snapshots = await Promise.all(
      this.deps.sessions().map((session) =>
        this.deps.snapshot(session).catch((error: unknown): CommandSnapshot => ({
          sessionId: session.id,
          commands: [],
          error: error instanceof Error ? error.message : String(error),
        })),
      ),
    )
    const json = JSON.stringify({ type: 'commands:snapshots', data: snapshots, timestamp: Date.now() })
    for (const ws of targets) if (ws.readyState === OPEN) ws.send(json)
  }
}

export interface FanoutDeps {
  /** A tab this far behind (bufferedAmount) stops receiving events. */
  maxBuffered: number
  /** Send the tab a fresh snapshot with its revision. */
  resync: (ws: FeedSocket) => void
  /** A tab fell behind (once per episode). */
  lagged?: (ws: FeedSocket, bufferedAmount: number) => void
  checkMs?: number
}

/** Broadcast to every dashboard tab. A tab that falls behind is marked: it
 *  gets no events until it caught up, then a snapshot instead of the ones it
 *  missed, even when no later event would reveal the gap. */
export class DashboardFanout {
  private readonly lagging = new Set<FeedSocket>()
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(private readonly deps: FanoutDeps) {}

  send(clients: Iterable<FeedSocket>, json: string): void {
    for (const ws of clients) {
      if (ws.readyState !== OPEN) {
        this.lagging.delete(ws)
        continue
      }
      if (this.lagging.has(ws)) continue
      if (ws.bufferedAmount > this.deps.maxBuffered) {
        this.lag(ws)
        continue
      }
      try {
        ws.send(json)
      } catch {
        // Closing mid-iteration: its close handler forgets it.
      }
    }
  }

  private lag(ws: FeedSocket): void {
    this.lagging.add(ws)
    this.deps.lagged?.(ws, ws.bufferedAmount)
    if (this.timer) return
    this.timer = setInterval(() => this.check(), this.deps.checkMs ?? 1000)
    this.timer.unref?.()
  }

  private check(): void {
    for (const ws of [...this.lagging]) {
      if (ws.readyState !== OPEN) this.lagging.delete(ws)
      else if (ws.bufferedAmount <= this.deps.maxBuffered / 2) {
        this.lagging.delete(ws)
        this.deps.resync(ws)
      }
    }
    if (this.lagging.size === 0 && this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }
}

export interface CommandMessageDeps {
  sessions: () => readonly PtySession[]
  allowed: (token?: string) => Promise<boolean>
  stop: (session: PtySession, id: string) => Promise<'requested' | 'not_found'>
  output: (session: PtySession, id: string) => Promise<string>
}

export interface CommandMessage {
  type: 'commands:stop' | 'commands:output'
  sessionId?: string
  id?: string
  token?: string
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Stop and Output always get an answer naming the command. */
export async function handleCommandMessage(
  ws: FeedSocket,
  msg: CommandMessage,
  deps: CommandMessageDeps,
): Promise<void> {
  if (typeof msg.id !== 'string' || msg.id.length > 100) return
  const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : ''
  const id = msg.id
  const reply = (type: string, data: object) => {
    if (ws.readyState === OPEN)
      ws.send(JSON.stringify({ type, data: { sessionId, id, ...data }, timestamp: Date.now() }))
  }
  const fail = (error: string) =>
    msg.type === 'commands:stop'
      ? reply('commands:stop-result', { ok: false, error })
      : reply('commands:output', { output: '', error })
  if (!(await deps.allowed(msg.token).catch(() => false))) return fail('Not authorized')
  const session = deps.sessions().find((s) => s.id === sessionId)
  if (!session) return fail('Session not found')
  if (msg.type === 'commands:stop') {
    try {
      const outcome = await deps.stop(session, id)
      reply(
        'commands:stop-result',
        outcome === 'requested'
          ? { ok: true, outcome }
          : { ok: false, outcome, error: 'Command not found or already finished' },
      )
    } catch (error) {
      fail(message(error))
    }
    return
  }
  try {
    reply('commands:output', { output: await deps.output(session, id) })
  } catch (error) {
    fail(message(error))
  }
}
