// The time a session waits for the person: a permission card, a question or a
// plan stays open. The chat leaves it out of a turn's worked time ("worked
// 3 min"). Claude's own transcript keeps the wait of a call in the `_meta` of
// its MCP result ("bridge/userWaitMs", set by the client host, or here for a
// refused call). ChatGPT and Antigravity report no such thing, and their call
// and result rows are written together once the call ends, so Bridge writes the
// waits itself, as `userWaits` on the next row of the chat it projects.
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import type { PendingMcpCall } from '../types/mcp'
import { onCommandsChanged } from './commands-change'
import { onInputActivity } from './input-activity'
import { INTERACTIVE_TOOLS } from './interactive-tools'
import { personWaitMs, type TaskRecord } from './mcp-task-record'
import { pendingMcpCalls } from './session-mcp-call'

type Span = [from: number, to: number]

// Keep a queued question across a disconnect. Only count time with its
// card delivered. A reported permission card is already open in either case.
type Stage = 'pending' | 'delivered'
export function asksPerson(call: PendingMcpCall, stage: Stage): boolean {
  return !!call.asked || ((stage === 'pending' || !!call.delivered) && INTERACTIVE_TOOLS.has(call.toolName))
}

export function hasQuestion(session: PtySession, stage: Stage): boolean {
  if (session.pendingElicitations?.size) return true
  for (const call of pendingMcpCalls.values())
    if (call.sessionId === session.id && asksPerson(call, stage)) return true
  return false
}

const tracked = new WeakMap<PtySession, PersonWaits>()

export class PersonWaits {
  private since: number | undefined
  private closed: Span[] = []
  private readonly off: Array<() => void>

  constructor(private readonly session: PtySession) {
    tracked.set(session, this)
    this.off = [
      onCommandsChanged((id) => {
        if (id === session.id) this.changed()
      }),
      onInputActivity(session, () => this.changed()),
    ]
    this.changed()
  }

  /** A card opened or closed: the wait lasts while any card is open. */
  changed(now = Date.now()): void {
    const open = hasQuestion(this.session, 'delivered')
    if (open) this.since ??= now
    else if (this.since !== undefined) {
      if (now > this.since) this.closed.push([this.since, now])
      this.since = undefined
    }
  }

  /** The rows with the waits so far on the first one the chat draws. A card
   *  still open gives its part up to now; the rest goes on a later row. */
  onto<T extends JsonlEntry>(rows: T[], now = Date.now()): T[] {
    const at = rows.findIndex((row) => row.message || row.content)
    if (at < 0) return rows
    this.changed(now)
    const spans = this.closed
    if (this.since !== undefined && now > this.since) {
      spans.push([this.since, now])
      this.since = now
    }
    if (!spans.length) return rows
    this.closed = []
    return rows.map((row, i) => (i === at ? { ...row, userWaits: spans } : row))
  }

  dispose(): void {
    for (const off of this.off) off()
    if (tracked.get(this.session) === this) tracked.delete(this.session)
  }
}

/** The client named the session's calls whose permission card is open. */
export function personWaitReported(session: PtySession): void {
  tracked.get(session)?.changed()
}

/** The client's word on one call: its card is open, or no longer. */
export function noteAsked(call: PendingMcpCall, waiting: boolean): void {
  call.asked = waiting
  if (waiting) call.askedAt ??= Date.now()
}

/** A refused call never ran: all its time since the card opened was the person's. */
export class ToolDeniedError extends Error {
  readonly waitedMs: number
  constructor(reason: string, call: Pick<PendingMcpCall, 'askedAt'>) {
    super(`Tool denied by user: ${reason}`)
    this.waitedMs = call.askedAt === undefined ? 0 : Date.now() - call.askedAt
  }
}

/** The `_meta` of an error result: how long the refused call had waited. */
export function waitMeta(waitedMs: unknown): { _meta?: Record<string, number> } {
  return typeof waitedMs === 'number' && waitedMs >= 1 ? { _meta: { 'bridge/userWaitMs': Math.round(waitedMs) } } : {}
}

/** A shell task that failed after it had waited on its card, refused as a rule:
 *  only a tool result can say how long the card was open, not a protocol error. */
export function failedAfterWait(task: Pick<TaskRecord, 'person' | 'error'>): Record<string, unknown> | undefined {
  const waited = waitMeta(personWaitMs(task))
  if (!waited._meta || !task.error) return undefined
  return { content: [{ type: 'text', text: `Error: ${task.error.message}` }], isError: true, ...waited }
}
