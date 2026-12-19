// PostToolUse of a Bridge tool on the user's machine (PP-1).
//
// The server picks the post hooks that apply to a call and hands them to the
// client with `mcp:call`; the client runs them between execution and delivery,
// so the raw result never leaves the machine before they have seen it. The
// client answers which hooks ran, and each engine's own PostToolUse path (the
// Codex gateway, Claude's hook relay, Antigravity's hook relay) skips exactly
// those hooks for that call. A client that does not answer keeps today's path.
import type { PostHookCall, PostHookRun } from '@kamin/bridge-contracts/hook-decision'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import type { PtySession } from '../types/pty'
import type { HookExecutionResult, HookInputPayload, RegisteredHook } from './types'
import { appendExecution } from './audit-log'
import { basePayload } from './bridge-hook-run'
import { relayCondition } from './hook-condition'
import { permissionOffer } from './permission-request'
import { getHook, listSession, registeredBy } from './registry'
import { BRIDGE_TOOL_PREFIX, matcherAccepts, matcherForCli } from './tool-names'

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
const POST_EVENTS = new Set(['PostToolUse', 'PostToolUseFailure'])

/** The post hooks of `tool` that the client can run: local command hooks of
 *  this session's engine whose matcher and condition accept the call. */
export function postHookOffer(session: PtySession, tool: string, input: Record<string, unknown>) {
  const cliName = BRIDGE_TOOL_PREFIX + tool
  const context = { cwd: session.cwd || session.host?.home, home: session.host?.home, bashHome: session.host?.home }
  const postHooks: PostHookCall[] = []
  for (const hook of listSession(session.id)) {
    const handler = hook.handler
    if (!POST_EVENTS.has(hook.event) || !registeredBy(session, hook) || hook.blockedReason) continue
    if (handler.type !== 'command' || hook.effectiveHost !== 'local' || handler.async || handler.once) continue
    const named = matcherAccepts(matcherForCli(hook.event, hook.matcher), cliName) || matcherAccepts(hook.matcher, tool)
    if (!named || (handler.if !== undefined && !relayCondition(handler.if, tool, [cliName], input, context))) continue
    postHooks.push({
      hookId: hook.id,
      event: hook.event as PostHookCall['event'],
      command: handler.command,
      ...(handler.args ? { args: handler.args } : {}),
      ...(handler.shell ? { shell: handler.shell } : {}),
      ...(hook.source.kind === 'plugin' ? { pluginId: hook.source.pluginId } : {}),
      ...(hook.codexToolHook
        ? { codexToolHook: { source: hook.source.kind, matcher: hook.matcher, handler: hook.handler } }
        : {}),
      timeoutMs: (handler.timeout ?? DEFAULT_TIMEOUT_MS / 1000) * 1000,
      // Each engine's own contract: the Codex and Antigravity relays and plugin
      // hooks withhold a result their hook could not check; Claude's CLI does not.
      required: !!capabilitiesOf(session.engine)?.hookMark || hook.source.kind === 'plugin',
      payload: { ...basePayload(session, hook.event), tool_name: cliName },
    })
  }
  return postHooks.length ? { postHooks } : {}
}

/** Everything a Bridge tool call offers the client: the permission and post hooks. */
export function hookOffer(session: PtySession, tool: string, input: Record<string, unknown>) {
  return { ...permissionOffer(session, tool), ...postHookOffer(session, tool, input) }
}

// The hooks the client ran, per call. A call is known by its tool and its
// arguments: every engine's PostToolUse carries both, and two calls alike in
// both match the same hooks, so either record serves either call.
const RAN_TTL_MS = 15 * 60 * 1000
const ran = new Map<string, { key: string; hookIds: Set<string>; expires: number }[]>()

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

const callKey = (tool: string, input: unknown) => `${tool}\0${canonical(input ?? {})}`

/** Record the post hooks the client ran on a call, and audit them as dispatched hooks are. */
export function noteClientRan(sessionId: string, tool: string, input: unknown, reported: unknown) {
  const now = Date.now()
  for (const [id, calls] of ran) if (!calls.some((call) => call.expires > now)) ran.delete(id)
  // Client input: only this session's post hooks count.
  const list = (reported as { ran?: unknown } | undefined)?.ran
  const runs = (Array.isArray(list) ? list : []).filter(
    (run): run is PostHookRun =>
      typeof run?.hookId === 'string' && POST_EVENTS.has(getHook(sessionId, run.hookId)?.event ?? ''),
  )
  if (!runs.length) return
  const calls = (ran.get(sessionId) ?? []).filter((call) => call.expires > now).slice(-255)
  calls.push({ key: callKey(tool, input), hookIds: new Set(runs.map((run) => run.hookId)), expires: now + RAN_TTL_MS })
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

/** Whether the client already ran `hookId` on this call; true once, then the hook is spent. */
export function takeClientRan(sessionId: string, hookId: string, tool: string, input: unknown): boolean {
  const calls = ran.get(sessionId)
  const key = callKey(tool.startsWith(BRIDGE_TOOL_PREFIX) ? tool.slice(BRIDGE_TOOL_PREFIX.length) : tool, input)
  const call = calls?.find((entry) => entry.key === key && entry.expires > Date.now() && entry.hookIds.has(hookId))
  if (!call) return false
  call.hookIds.delete(hookId)
  if (!call.hookIds.size) calls!.splice(calls!.indexOf(call), 1)
  if (!calls!.length) ran.delete(sessionId)
  return true
}

/** Whether the client already ran post hook `hook` on this call of an Antigravity Bridge tool (`mcp_bridge_<tool>`). */
export function ranForCall(sessionId: string, hook: RegisteredHook, rawName: string, input: unknown): boolean {
  if (!POST_EVENTS.has(hook.event) || !rawName.startsWith('mcp_bridge_')) return false
  return takeClientRan(sessionId, hook.id, rawName.slice('mcp_bridge_'.length), input)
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
