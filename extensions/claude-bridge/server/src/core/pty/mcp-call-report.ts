// What happens to an ordinary (non-durable) client-run call when its client is
// gone. Only durable tasks are journaled on the client; an ordinary call — the
// Bash or Grep a live child runs — exists only in the client process that
// received it. So the rule is kept here, from the client's command report:
//
// - the same client process on a new socket still holds every call it
//   received, so an id it does not report never reached it and is sent again
//   (INC-2026-0093);
// - a different client process (the app was killed or restarted) can never
//   answer a call delivered to the previous one: a call that only reads runs
//   again once on the new process, and one whose permission or question card was
//   still open never ran, so the new process asks again; any other call is answered
//   with the reason, so nothing runs twice silently and nothing stays RUNNING;
// - when no client comes back within the detach window, every call still
//   waiting is answered with the reason before the CLI is stopped.
import type { PtySession } from '../types/pty'
import { warnLog } from '../logging'
import { handleMcpResponse, pendingMcpCalls, trySendMcpCall } from './session-mcp-call'
import { sessionToolAccess } from './mcp-session-catalog'
import { LOST_RUN_REASON } from './mcp-task-lost'
import { holdTasksForPerson } from './mcp-task-person'
import { mcpTasks } from './mcp-tasks'
import { foregroundCallsAnswered } from './mcp-foreground-calls'
import { INTERACTIVE_TOOLS } from './interactive-tools'
import { noteAsked, personWaitReported } from './person-waits'

/** The client process behind each socket, as its command report names it. */
const instances = new WeakMap<object, string>()

/** How long a lapsed session waits for its answers to reach the CLI before it is stopped. */
export const ANSWER_FLUSH_MS = 2_000

function errorResult(text: string) {
  return { isError: true, content: [{ type: 'text', text }] }
}

/**
 * Reconcile the session's delivered calls with the report of the client now
 * bound to it. `reportedIds` is undefined when the report is capped and so
 * cannot prove a call absent. `instance` is the reporting client process;
 * an older client that does not name it keeps the same-process rule.
 */
export function reconcileReportedCalls(
  session: PtySession,
  reportedIds: ReadonlySet<string> | undefined,
  instance: string | undefined,
): void {
  if (instance && session.ws && typeof session.ws === 'object') instances.set(session.ws, instance)
  for (const [requestId, pending] of [...pendingMcpCalls]) {
    if (pending.sessionId !== session.id || !pending.delivered || pending.deliveredTo === session.ws) continue
    const ranOn =
      pending.deliveredTo && typeof pending.deliveredTo === 'object' ? instances.get(pending.deliveredTo) : undefined
    if (instance && ranOn !== instance) {
      lostWithClient(session, requestId)
      continue
    }
    if (!reportedIds || reportedIds.has(requestId)) continue
    warnLog('MCP call lost with a previous client socket — redelivering', {
      sessionId: session.id,
      requestId,
      toolName: pending.toolName,
      elapsedMs: Date.now() - pending.createdAt,
    })
    redeliver(session, requestId)
  }
}

/**
 * The calls whose permission card the client has open: their deadline counts the
 * work, not the person, so its clock stands until a report no longer names them.
 * With no client bound to the session (no report) nobody can answer the card,
 * and every clock runs. `known`: all the calls the report names.
 */
export function holdForPerson(
  session: PtySession,
  waiting: ReadonlySet<string> = new Set(),
  known?: ReadonlySet<string>,
): void {
  for (const [requestId, pending] of pendingMcpCalls) {
    if (pending.sessionId !== session.id) continue
    pending.deadline?.human(waiting.has(requestId))
    if (known?.has(requestId)) noteAsked(pending, waiting.has(requestId))
  }
  personWaitReported(session)
  void holdTasksForPerson(mcpTasks, session, waiting, known)
}

function redeliver(session: PtySession, requestId: string): void {
  const pending = pendingMcpCalls.get(requestId)!
  pending.delivered = false
  pending.deliveredTo = undefined
  trySendMcpCall(session, requestId, pending)
}

/** The client process that ran the call is gone: its result can never come. */
function lostWithClient(session: PtySession, requestId: string): void {
  const pending = pendingMcpCalls.get(requestId)!
  const unanswered = pending.asked || INTERACTIVE_TOOLS.has(pending.toolName)
  const rerun = unanswered || (!pending.rerunLost && sessionToolAccess(session, pending.toolName) === 'read')
  warnLog('MCP call lost with its client process', {
    sessionId: session.id,
    requestId,
    toolName: pending.toolName,
    rerun,
    elapsedMs: Date.now() - pending.createdAt,
  })
  if (!rerun) return handleMcpResponse(requestId, errorResult(LOST_RUN_REASON))
  if (!unanswered) pending.rerunLost = true
  redeliver(session, requestId)
}

/**
 * The detach window lapsed: answer every call of the session that is still
 * waiting with its `text`, and settle once the CLI's requests were answered (or
 * after ANSWER_FLUSH_MS), so the CLI records the reason and not its own
 * "connection closed" when it is stopped.
 */
export function answerAbandonedCalls(
  session: PtySession,
  text: (asked: boolean | undefined) => string,
  end: () => void,
): void {
  const calls = [...pendingMcpCalls].filter(([, call]) => call.sessionId === session.id)
  // Nothing waits: the session ends at once, as before.
  if (!calls.length) return end()
  for (const [id, call] of calls) handleMcpResponse(id, errorResult(text(call.asked)))
  void foregroundCallsAnswered(session.id, ANSWER_FLUSH_MS).finally(end)
}
