import { observeFileCaller } from './antigravity-file-caller'
// One answer to agy for its hook call: Bridge's own gate and the user's hooks.
import type { PtySession } from '../types/pty'
import { antigravityHookPolicy, antigravityUserHooks } from './antigravity-hooks'
import { observeAntigravitySubagents } from './antigravity-subagent-hooks'
import { askForHook } from './hook-ask'

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** agy ends a hook command after 600 seconds (antigravity-home.ts). The question
 *  ends before that, so an unanswered one is a refusal and never agy's choice. */
const ANSWER_WITHIN_MS = 590_000

/** A hook's `ask` goes on the chat's permission card. agy's own `force_ask`
 *  opens a dialog in its terminal, which the chat does not show. */
async function askPerson(
  session: PtySession,
  payload: Record<string, unknown>,
  reason: unknown,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const call = record(payload.toolCall) ? payload.toolCall : {}
  const input = record(call.args) ? call.args : {}
  const policy = antigravityHookPolicy(session)
  const refused = await askForHook(
    session,
    String(call.name ?? '').replace(/^mcp_bridge_/, ''),
    input,
    typeof reason === 'string' ? reason : undefined,
    AbortSignal.any([signal, AbortSignal.timeout(ANSWER_WITHIN_MS)]),
  )
  if (refused) return { decision: 'deny', reason: refused }
  if (antigravityHookPolicy(session) !== policy)
    return { decision: 'deny', reason: 'Hook policy changed while the person was asked; retry the call' }
  return {}
}

/** The Bridge tool gate always wins over a user allow; a user deny/ask wins
 * over Bridge's automatic approval. A continuing Stop must not finish a turn. */
export async function withAntigravityUserHooks(
  session: PtySession,
  event: string,
  payload: Record<string, unknown>,
  native: (payload: Record<string, unknown>) => object | undefined | Promise<object | undefined>,
  signal: AbortSignal = new AbortController().signal,
): Promise<object | undefined> {
  if (event === 'PreToolUse') {
    const gate = await native(payload)
    if (record(gate) && gate.decision === 'deny') return gate
    const user = await antigravityUserHooks(session, event, payload)
    if (user.decision === 'force_ask') {
      const { reason } = user
      delete user.decision
      delete user.reason
      Object.assign(user, await askPerson(session, payload, reason, signal))
    }
    const answer = { ...gate, ...user }
    if (answer.decision !== 'deny') observeFileCaller(session, payload, true)
    observeAntigravitySubagents(session, event, payload, answer)
    return answer
  }
  if (event === 'Stop') {
    const user = await antigravityUserHooks(session, event, payload)
    if (user.decision === 'continue') return user
    return { ...(await native(payload)), ...user }
  }
  if (event === 'PostToolUse') observeFileCaller(session, payload, false)
  const base = await native(payload)
  const answer = { ...base, ...(await antigravityUserHooks(session, event, payload)) }
  observeAntigravitySubagents(session, event, payload, answer)
  // Status stdout is rendered below the native footer; an absent answer must
  // remain absent rather than printing an empty JSON object into that frame.
  return Object.keys(answer).length ? answer : undefined
}
