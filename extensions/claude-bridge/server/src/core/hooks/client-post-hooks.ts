// PostToolUse of a Bridge tool on the user's machine (PP-1).
//
// The server picks the post hooks that apply to a call and hands them to the
// client with `mcp:call`; the client runs them between execution and delivery,
// so the raw result never leaves the machine before they have seen it. The
// client answers which hooks ran, and each engine's own PostToolUse path (the
// Codex gateway, Claude's hook relay, Antigravity's hook relay) skips exactly
// those hooks for that call. A client that does not answer keeps today's path.
import type { PostHookCall, PostHookRun } from '@kamin/bridge-contracts/hook-decision'
import type { PtySession } from '../types/pty'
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
    const named =
      matcherAccepts(matcherForCli(hook.event, hook.matcher), cliName) || matcherAccepts(hook.matcher, tool)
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
      required: hook.codexToolHook === true || hook.source.kind === 'plugin',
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
export function noteClientRan(session: PtySession, tool: string, input: unknown, runs: readonly PostHookRun[]) {
  const now = Date.now()
  const calls = (ran.get(session.id) ?? []).filter((call) => call.expires > now).slice(-255)
  calls.push({ key: callKey(tool, input), hookIds: new Set(runs.map((run) => run.hookId)), expires: now + RAN_TTL_MS })
  ran.set(session.id, calls)
  for (const run of runs) {
    const hook = getHook(session.id, run.hookId)
    if (!hook) continue
    appendExecution({
      ts: now,
      tokenId: session.tokenId ?? 'unknown',
      sessionId: session.id,
      hookId: hook.id,
      event: hook.event,
      matcher: hook.matcher,
      source: hook.source,
      effectiveHost: hook.effectiveHost,
      outcome: run.outcome,
      exitCode: run.exitCode,
      durationMs: run.durationMs,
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
  return true
}

export function forgetClientRan(sessionId: string): void {
  ran.delete(sessionId)
}
