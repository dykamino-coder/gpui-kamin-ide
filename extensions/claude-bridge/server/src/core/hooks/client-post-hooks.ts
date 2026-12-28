// PostToolUse of a Bridge tool on the user's machine (PP-1).
//
// The server picks the post hooks that apply to a call and hands them to the
// client with `mcp:call`; the client runs them between execution and delivery,
// so the raw result never leaves the machine before they have seen it. The
// client answers which hooks ran, and each engine's own PostToolUse path (the
// Codex gateway, Claude's hook relay, Antigravity's hook relay) skips exactly
// those hooks for that call. A client that does not answer keeps today's path.
// This file is the skip side every engine relay imports; the offer is call-offer.ts.
import type { PostHookRun } from '@kamin/bridge-contracts/hook-decision'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { noteForModel } from '../pty/model-notes'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { readHookOperations, type HookOperation } from '@kamin/bridge-contracts/hook-operations'
import type { PtySession } from '../types/pty'
import type {
  HookEvent,
  HookExecutionResult,
  HookInputPayload,
  HookMatcher,
  HookSettings,
  HookSource,
  RegisteredHook,
} from './types'
import { hookBlockedReason, runsInBackground, type HookNotice } from './hook-capabilities'
import { appendExecution } from './audit-log'
import { getHook } from './registry'
import { postTaken, settlePosts } from './post-once'
import { callKey } from './call-key'

const POST_EVENTS = new Set(['PostToolUse', 'PostToolUseFailure'])

// The hooks the client ran, per call. A call is known by its tool and its
// arguments: every engine's PostToolUse carries both, and two calls alike in
// both match the same hooks, so either record serves either call.
const RAN_TTL_MS = 15 * 60 * 1000
const ran = new Map<string, { key: string; hookIds: Set<string>; expires: number }[]>()

export function noteClientResult(
  sessionId: string,
  call: { toolName: string; input: unknown },
  outcome: { requestId: string; type: string; postHooks?: unknown },
) {
  noteClientRan(
    sessionId,
    call.toolName,
    call.input,
    outcome.type === 'mcp:response' ? outcome.postHooks : undefined,
    outcome.requestId,
  )
}

/** Record the post hooks the client ran on a call, and audit them as dispatched hooks are. */
export function noteClientRan(sessionId: string, tool: string, input: unknown, reported: unknown, requestId?: string) {
  const now = Date.now()
  for (const [id, calls] of ran) if (!calls.some((call) => call.expires > now)) ran.delete(id)
  // Client input: only this session's post hooks count.
  const list = (reported as { ran?: unknown } | undefined)?.ran
  const runs = (Array.isArray(list) ? list : []).filter(
    (run): run is PostHookRun =>
      typeof run?.hookId === 'string' && POST_EVENTS.has(getHook(sessionId, run.hookId)?.event ?? ''),
  )
  const key = callKey(tool, input)
  settlePosts(sessionId, requestId, key, runs)
  if (!runs.length) return
  const calls = (ran.get(sessionId) ?? []).filter((call) => call.expires > now).slice(-255)
  calls.push({ key, hookIds: new Set(runs.map((run) => run.hookId)), expires: now + RAN_TTL_MS })
  ran.set(sessionId, calls)
  for (const run of runs) {
    const hook = getHook(sessionId, run.hookId)!
    appendExecution({
      ts: now,
      tokenId: undefined,
      sessionId,
      hookId: hook.id,
      event: hook.event,
      matcher: hook.matcher,
      source: hook.source,
      effectiveHost: hook.effectiveHost,
      outcome: run.outcome,
      exitCode: Number(run.exitCode),
      durationMs: Number(run.durationMs) || 0,
    })
  }
}

/** Whether the client already ran `hookId` on this call; one receipt per execution. */
export function takeClientRan(sessionId: string, hookId: string, tool: string, input: unknown): boolean {
  const calls = ran.get(sessionId)
  const key = callKey(tool, input)
  const call = calls?.find((entry) => entry.key === key && entry.expires > Date.now() && entry.hookIds.has(hookId))
  if (!call) {
    const hook = getHook(sessionId, hookId)
    return !!hook && postTaken(hook)
  }
  call.hookIds.delete(hookId)
  if (!call.hookIds.size) calls!.splice(calls!.indexOf(call), 1)
  if (!calls!.length) ran.delete(sessionId)
  return true
}

/** Whether the client already ran post hook `hook` on this call of an Antigravity Bridge tool (`mcp_bridge_<tool>`). */
export function ranForCall(sessionId: string, hook: RegisteredHook, rawName: string, input: unknown): boolean {
  if (!POST_EVENTS.has(hook.event)) return false
  return takeClientRan(sessionId, hook.id, rawName.replace(/^mcp_bridge_/, ''), input)
}

/** A native relay's answer for a post hook the client already ran on this
 *  Bridge tool's result: done, with nothing to add; undefined otherwise. */
export function ranOnClient(
  sessionId: string,
  hookId: string,
  payload: HookInputPayload,
): HookExecutionResult | undefined {
  if (!takeClientRan(sessionId, hookId, String(payload.tool_name ?? ''), payload.tool_input)) return undefined

  return { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 }
}

/** The hook operations this session's client executes (PP-4); an older client is read from its flags. */
export function clientHookOperations(session: Pick<PtySession, 'host' | 'launchConfig'>): HookOperation[] {
  const host = session.host
  return readHookOperations(host?.hookOperations, {
    ...(session.launchConfig?.codexHookProtocol ? { codexHookProtocol: session.launchConfig.codexHookProtocol } : {}),
    ...(host?.taskCreationProtocol ? { taskCreationProtocol: host.taskCreationProtocol } : {}),
    ...(host?.taskCompletionProtocol ? { taskCompletionProtocol: host.taskCompletionProtocol } : {}),
  })
}

const PRE_EVENTS = new Set(['PreToolUse', 'PermissionRequest'])

/** The engine's selection notices, plus one per hook the client cannot run as it needs (PP-4). They are
 *  queued with the selection, so they show at session start, before the first tool call. */
export function withClientGaps(
  engine: AgentEngineId,
  selected: { hooks: HookSettings; sourceByMatcher: Map<HookMatcher, HookSource>; notices: HookNotice[] },
  session: Pick<PtySession, 'host' | 'launchConfig'>,
  sessionId?: string,
): HookNotice[] {
  const operations = clientHookOperations(session)
  const relay = !!capabilitiesOf(engine)?.hookMark
  const gaps: HookNotice[] = []
  for (const [event, groups] of Object.entries(selected.hooks) as [HookEvent, HookMatcher[]][])
    for (const group of groups ?? []) {
      const source = selected.sourceByMatcher.get(group) ?? { kind: 'user' }
      for (const handler of group.hooks) {
        if (hookBlockedReason(handler)) continue
        const toolEvent = PRE_EVENTS.has(event) || POST_EVENTS.has(event)
        const reason = runsInBackground(handler)
          ? relay && toolEvent && !operations.includes('pre-tool')
            ? 'this client cannot run the hook; update KaminIDE or the Bridge client'
            : undefined
          : relay && PRE_EVENTS.has(event) && !operations.includes('pre-tool')
            ? 'this client cannot run the hook before a tool call, so matching tools are refused; update KaminIDE or the Bridge client'
            : (relay || source.kind === 'plugin') && POST_EVENTS.has(event) && !operations.includes('post-tool')
              ? "this client cannot run the hook on a Bridge tool's result before it leaves the machine: the result reaches the Bridge server first; update KaminIDE or the Bridge client"
              : undefined
        if (reason) gaps.push({ event, source, matcher: group.matcher, handler, reason })
      }
    }
  // The model hears it once too (PP-3's note route): a plugin's hook that cannot run is not silently missing.
  if (sessionId)
    for (const gap of gaps) {
      const owner = gap.source.kind === 'plugin' ? `plugin ${gap.source.pluginId}` : 'the user settings'
      noteForModel(
        sessionId,
        `Bridge note: a ${gap.event} hook of ${owner} does not run as it needs in this chat: ${gap.reason}.`,
      )
    }
  return [...selected.notices, ...gaps]
}
