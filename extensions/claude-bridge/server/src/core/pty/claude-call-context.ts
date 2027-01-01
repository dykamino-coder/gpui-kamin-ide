// The model context a tool call of Claude came from. Claude Code names only the
// call itself (`claudecode/toolUseId`, seen in 2.1.354), not the agent; the
// session's proxy saw the answer that made the call and the request before it.
import type { PtySession } from '../types/pty'
import { keepLatest } from '@kamin/bridge-contracts/keep-latest'

/** Calls come within seconds after the answer; the rest are answers of agents that work side by side. */
const KEPT = 512
const contexts = new WeakMap<PtySession, Map<string, { rules: Set<string>; caller: string }>>()

/** `rules`: the ids of the rules that the request behind this answer carried. */
export function noteToolContext(session: PtySession, toolUseId: string, rules: Set<string>, agent?: string): void {
  const calls = contexts.get(session) ?? new Map<string, { rules: Set<string>; caller: string }>()
  contexts.set(session, calls)
  keepLatest(calls, toolUseId, { rules, caller: agent ? 'child:' + agent : 'main' }, KEPT)
}

/** Undefined without the proxy (live answers are off): the context is then not known. */
export function claudeCallContext(params: unknown, session: PtySession): Set<string> | undefined {
  return toolContext(session, params)?.rules
}

export function claudeFileCaller(session: PtySession, params: unknown) {
  return toolContext(session, params)?.caller
}

function toolContext(session: PtySession, params: unknown) {
  const id = (params as { _meta?: Record<string, unknown> } | null | undefined)?._meta?.['claudecode/toolUseId']
  return typeof id === 'string' ? contexts.get(session)?.get(id) : undefined
}
