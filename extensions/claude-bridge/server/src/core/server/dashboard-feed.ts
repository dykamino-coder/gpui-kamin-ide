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
import { persistedContextTokens, ptySessionCounters } from '../dashboard/pty-session-counters'
import { sendFeed, watchFeedWritable } from './feed-writes'
import { sessionConversationFields } from '../dashboard/session-conversations'
import {
  encodeDashboardFrame,
  type DashboardCommandReply,
  type DashboardServerFrame,
  type EncodedFrame,
} from '@kamin/bridge-contracts/dashboard-wire'
import { errorText } from '@kamin/bridge-contracts/error-text'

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
  conversationId: string | null
  duplicateSessionIds: string[]
}

export function sessionRow(
  s: PtySession,
  persisted: ReadonlyMap<string, number>,
  all: readonly PtySession[],
): DashboardSessionRow {
  return {
    id: s.id,
    ...sessionConversationFields(s, all),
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
  const all = deps.sessions()
  send({ seq: revision, data: { ptySessions: all.map((s) => sessionRow(s, persisted, all)) } })
}

export interface FeedSocket {
  readonly readyState: number
  readonly bufferedAmount: number
  send(json: string, completed?: (error?: Error) => void): void
}

const OPEN = 1
export { CommandFeed } from './command-feed'
export type { CommandFeedDeps } from './command-feed'

export interface FanoutDeps {
  /** A tab this far behind (bufferedAmount) stops receiving events. */
  maxBuffered: number
  /** Send the tab a fresh snapshot with its revision. */
  resync: (ws: FeedSocket) => void
  /** A tab fell behind (once per episode). */
  lagged?: (ws: FeedSocket, bufferedAmount: number) => void
  writable?: typeof watchFeedWritable
}

/** Broadcast to every dashboard tab. A tab that falls behind is marked: it
 *  gets no events until it caught up, then a snapshot instead of the ones it
 *  missed, even when no later event would reveal the gap. */
export class DashboardFanout {
  private readonly lagging = new Map<FeedSocket, () => void>()

  constructor(private readonly deps: FanoutDeps) {}

  send(clients: Iterable<FeedSocket>, json: EncodedFrame<DashboardServerFrame>): void {
    for (const ws of clients) {
      if (ws.readyState !== OPEN) {
        this.forget(ws)
        continue
      }
      if (this.lagging.has(ws)) continue
      if (ws.bufferedAmount > this.deps.maxBuffered) {
        this.lag(ws)
        continue
      }
      try {
        sendFeed(ws, json)
      } catch {
        // Closing mid-iteration: its close handler forgets it.
      }
    }
  }

  private lag(ws: FeedSocket): void {
    this.lagging.set(
      ws,
      (this.deps.writable ?? watchFeedWritable)(ws, () => this.check(ws)),
    )
    this.deps.lagged?.(ws, ws.bufferedAmount)
  }

  private forget(ws: FeedSocket): void {
    this.lagging.get(ws)?.()
    this.lagging.delete(ws)
  }

  private check(ws: FeedSocket): void {
    if (!this.lagging.has(ws)) return
    if (ws.readyState !== OPEN) this.forget(ws)
    else if (ws.bufferedAmount <= this.deps.maxBuffered / 2) {
      this.forget(ws)
      this.deps.resync(ws)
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

const message = (error: unknown): string => errorText(error)

/** Stop and Output always get an answer naming the command. */
export async function handleCommandMessage(
  ws: FeedSocket,
  msg: CommandMessage,
  deps: CommandMessageDeps,
): Promise<void> {
  if (typeof msg.id !== 'string' || msg.id.length > 100) return
  const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : ''
  const id = msg.id
  const reply = (
    type: 'commands:stop-result' | 'commands:output',
    data: Omit<DashboardCommandReply, 'sessionId' | 'id'>,
  ) => {
    if (ws.readyState === OPEN)
      sendFeed(ws, encodeDashboardFrame({ type, data: { sessionId, id, ...data }, timestamp: Date.now() }))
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
