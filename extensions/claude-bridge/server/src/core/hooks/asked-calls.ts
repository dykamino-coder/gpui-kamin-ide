// A PreToolUse hook answered `ask`, and what the person said (hook-ask.ts,
// claude-tool-permission.ts).
//
// Claude Code runs the hook, then sends a PermissionRequest that names neither
// the hook nor its reason: the hook's answer is kept here until then. A call the
// person allowed for a hook goes to the client marked `confirmed`, so the
// client's own policy card does not ask a second time for the same call.
import { parseHookDecision } from '@kamin/bridge-contracts/hook-decision'
import type { PtySession } from '../types/pty'
import type { HookExecutionResult, HookInputPayload } from './types'
import { callKey } from './call-key'
import { getHook } from './registry'

const KEPT_MAX = 256
function keep<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > KEPT_MAX) map.delete(map.keys().next().value!)
}
function of<V>(all: WeakMap<PtySession, Map<string, V>>, session: PtySession): Map<string, V> {
  let own = all.get(session)
  if (!own) all.set(session, (own = new Map()))
  return own
}

/** By call: the hooks that asked, with their reasons. */
const asks = new WeakMap<PtySession, Map<string, Map<string, string | undefined>>>()

/** Keep a PreToolUse hook's `ask` for the permission request that follows it. */
export function noteHookAsk(
  session: PtySession,
  hookId: string,
  event: string,
  payload: HookInputPayload,
  result: HookExecutionResult,
): void {
  if (event !== 'PreToolUse') return
  const own = of(asks, session)
  const decision = parseHookDecision(event, result)
  const tool = String(payload.tool_name ?? '')
  // The hook decides anew on every call: its earlier answer to a call like this one ends here.
  own.get(callKey(tool, payload.tool_input))?.delete(hookId)
  if (decision.verdict !== 'ask') return
  const key = callKey(tool, decision.updatedInput ?? payload.tool_input)
  keep(own, key, (own.get(key) ?? new Map()).set(hookId, decision.reason))
}

/** The hooks' `ask` on this call: their reasons, or undefined when no hook asked. It stays: calls alike may run at once. */
export function hookAskOn(session: PtySession, tool: string, input: unknown): { reason?: string } | undefined {
  const asked = [...(asks.get(session)?.get(callKey(tool, input)) ?? [])].filter(([id]) => getHook(session.id, id))
  if (!asked.length) return undefined
  const reason = [...new Set(asked.flatMap(([, text]) => text ?? []))].join('\n')
  return reason ? { reason } : {}
}

/** The engine starts an allowed call at once. One that never came (the turn was
 *  stopped) must not answer for a call like it later on. */
const ALLOWED_FOR_MS = 60_000
/** By call: until when each answer waits for its call to reach the client. */
const allowed = new WeakMap<PtySession, Map<string, number[]>>()
/** The requests that took one: a redelivered request is still the call the person allowed. */
const taken = new WeakMap<PtySession, Map<string, true>>()

export function noteConfirmed(session: PtySession, tool: string, input: unknown): void {
  const own = of(allowed, session)
  const key = callKey(tool, input)
  keep(own, key, [...(own.get(key) ?? []), Date.now() + ALLOWED_FOR_MS])
}

/** What request `id` tells the client about this call: the person already allowed it on the hook's card. */
export function confirmedOffer(session: PtySession, id: string, tool: string, input: unknown): { confirmed?: true } {
  if (taken.get(session)?.has(id)) return { confirmed: true }
  const own = allowed.get(session)
  const key = callKey(tool, input)
  const left = own?.get(key)?.filter((until) => until > Date.now()) ?? []
  if (!own || !left.length) return {}
  if (left.length > 1) own.set(key, left.slice(1))
  else own.delete(key)
  keep(of(taken, session), id, true)
  return { confirmed: true }
}
