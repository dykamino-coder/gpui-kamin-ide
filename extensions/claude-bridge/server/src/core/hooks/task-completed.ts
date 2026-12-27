import { sessionOnce } from './session-once'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { parseTodos } from '@kamin/bridge-contracts/todos'
import { nativeConversationIdentity } from '../pty/session-conversation-identity'
import type { PtySession } from '../types/pty'
import { callHook } from './background-hooks'
import { listSession, registeredBy } from './registry'
import { matcherAccepts } from './tool-names'
import type { RegisteredHook } from './types'
import { sendToClient } from '../pty/session-io'

const consumed = new WeakSet<RegisteredHook>()
type Gate = {
  requestId: string
  check: (ids: unknown, createdIds: unknown) => Promise<string | undefined>
  started: boolean
}
const writing = new WeakMap<PtySession, Gate>()

// The client compares its private confirmed list after permission. It sends
// only IDs. Never trust a client-provided subject, status or hook command.
export async function checkTaskChanges(session: PtySession, requestId: string, ids: unknown, createdIds: unknown = []) {
  const gate = writing.get(session)
  if (!gate || gate.requestId !== requestId || gate.started) return
  gate.started = true
  const ws = session.ws
  let reason: string | undefined
  try {
    reason = await gate.check(ids, createdIds)
  } catch {
    reason = 'Task hook failed. Check the hook log.'
  }
  if (session.ws === ws && writing.get(session) === gate)
    sendToClient(ws, { type: 'mcp:todo-result', requestId, allowed: !reason, reason })
}

export async function writeWithTaskHooks(
  session: PtySession,
  requestId: string,
  todos: unknown,
  signal: AbortSignal | undefined,
  commit: (completion?: boolean, creation?: boolean) => Promise<unknown>,
): Promise<unknown> {
  const failure = (text: string) => ({ isError: true, content: [{ type: 'text', text }] })
  if (!capabilitiesOf(session.engine)?.hookMark) return commit()
  if (writing.has(session)) return failure('TodoWrite in progress. Refresh TodoList before retrying.')
  const hooks = listSession(session.id).filter(
    (h) =>
      (h.event === 'TaskCompleted' || h.event === 'TaskCreated') &&
      h.bridgeHook &&
      registeredBy(session, h) &&
      matcherAccepts(h.matcher, '') &&
      !consumed.has(h),
  )
  if (!hooks.length) return commit()
  const next = parseTodos(todos)
  if (typeof next === 'string') return failure(next)
  const completion =
    hooks.some((h) => h.event === 'TaskCompleted') && next.some((item) => item.taskId && item.status === 'completed')
  const creation = hooks.some((h) => h.event === 'TaskCreated') && next.some((item) => item.taskId)
  if (creation && session.host?.taskCreationProtocol !== 1)
    return failure('TaskCreated requires an updated workspace client. Refresh the client before creating tasks.')
  if (completion && session.host?.taskCompletionProtocol !== 1)
    return failure('TaskCompleted requires an updated workspace client. Refresh the client before completing tasks.')
  const ws = session.ws
  const engine = session.engine
  const identity = nativeConversationIdentity(session) ?? session.id
  const changed = () =>
    signal?.aborted ||
    session.teardown ||
    session.ws !== ws ||
    session.engine !== engine ||
    (nativeConversationIdentity(session) ?? session.id) !== identity
  const cancelled = 'Task check interrupted. Refresh TodoList before retrying.'
  const check: Gate['check'] = async (ids, createdIds) => {
    if (changed() || !Array.isArray(ids) || !Array.isArray(createdIds)) return cancelled
    const count = ids.length + createdIds.length
    if (!count || count > next.length || (!completion && ids.length) || (!creation && createdIds.length))
      return cancelled
    const completed = new Set(ids)
    const created = new Set(createdIds)
    // Unique task IDs make duplicate, overlapping and unknown transitions fail the count.
    const tasks = next.filter(
      (item) =>
        item.taskId && (created.has(item.taskId) || (item.status === 'completed' && completed.has(item.taskId))),
    )
    if (tasks.length !== count) return cancelled
    const deadline = performance.now() + 10000
    for (const item of tasks) {
      const event = created.has(item.taskId) ? 'TaskCreated' : 'TaskCompleted'
      const blocked =
        event === 'TaskCreated' ? 'TaskCreated hook blocked creation.' : 'TaskCompleted hook blocked completion.'
      for (const hook of hooks) {
        if (hook.event !== event || consumed.has(hook)) continue
        const timeoutMs = Math.floor(deadline - performance.now())
        if (timeoutMs < 1 || changed() || writing.get(session) !== gate) return cancelled
        const result = await callHook(
          session.id,
          hook.id,
          {
            hook_event_name: event,
            session_id: identity,
            cwd: session.cwd,
            task_id: item.taskId,
            task_subject: item.content,
            task_status: item.status,
          },
          ws,
          session.tokenId,
          { cwd: session.cwd },
          { timeoutMs },
        )
        if (changed()) return cancelled
        if (result.exitCode === 2) return blocked
        if (result.exitCode !== 0 || result.outcome !== 'success') return `${event} hook failed. Check the hook log.`
        let data = result.jsonOutput
        if (!data && result.stdout.trimStart().startsWith('{')) {
          try {
            data = JSON.parse(result.stdout)
          } catch {
            return `Invalid ${event} hook response.`
          }
        }
        if (data?.decision === 'block' || (event === 'TaskCompleted' && data?.continue === false)) return blocked
        if (sessionOnce(hook)) consumed.add(hook)
      }
    }
    if (changed()) return cancelled
  }
  const gate: Gate = { requestId, check, started: false }
  writing.set(session, gate)
  try {
    return await commit(completion, creation)
  } finally {
    writing.delete(session)
  }
}
