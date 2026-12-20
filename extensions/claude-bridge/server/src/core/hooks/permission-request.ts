import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { parseRule, relayCondition } from './hook-condition'
import { dispatchHook } from './dispatcher'
import { listSession, registeredBy } from './registry'
import { BRIDGE_TOOL_PREFIX, matcherAccepts } from './tool-names'
import { INTERACTIVE_TOOLS } from '../pty/interactive-tools'
import { nativeConversationIdentity } from '../pty/session-conversation-identity'
import type { PtySession } from '../types/pty'
import type { HookExecutionResult, RegisteredHook } from './types'

const consumed = new WeakSet<RegisteredHook>()
const runningOnce = new WeakSet<RegisteredHook>()
function matches(session: PtySession, tool: string, input?: Record<string, unknown>) {
  if (!capabilitiesOf(session.engine)?.hookMark) return []
  const prefix =
    capabilitiesOf(session.engine)?.hookMark === 'antigravityHook'
      ? 'mcp_bridge_'
      : INTERACTIVE_TOOLS.has(tool)
        ? 'mcp__bridge_interactive__'
        : 'mcp__bridge__'
  const found: { hook: RegisteredHook; name: string }[] = []
  for (const hook of listSession(session.id)) {
    if (hook.event !== 'PermissionRequest' || !hook.bridgeHook || !registeredBy(session, hook) || consumed.has(hook))
      continue
    const names = [tool, BRIDGE_TOOL_PREFIX + tool, prefix + tool]
    const name = names.find((value) => matcherAccepts(hook.matcher, value))
    if (!name) continue
    if (hook.handler.if !== undefined) {
      // Filter unrelated tools before offering a round trip. Evaluate arguments
      // only for an actual prompt, with the server-owned pending input.
      if (!input) {
        const rule = parseRule(hook.handler.if)
        if (!rule || !names.includes(rule.tool)) continue
      } else if (
        !relayCondition(hook.handler.if, tool, names, input, {
          cwd: session.cwd || session.host?.home,
          home: session.host?.home,
          bashHome: session.host?.home,
        })
      )
        continue
    }
    found.push({ hook, name })
  }
  return found
}

// Only a real ask takes the extra round trip. The client still applies its
// own deny rules and requires the usual confirmation after a successful hook.
export function permissionOffer(session: PtySession, tool: string) {
  return matches(session, tool).length ? { permissionHook: true } : {}
}

// Durable tasks share a workspace owner. Only the socket offered this task
// can request the hook. Do not retain commands or inputs with the ticket.
const offers = new WeakMap<PtySession['ws'], Map<string, 'pending' | 'running' | 'done'>>()
export function offerTaskPermission(session: PtySession, id: string, tool: string) {
  const offer = permissionOffer(session, tool)
  if (offer.permissionHook) {
    let ids = offers.get(session.ws)
    if (!ids) offers.set(session.ws, (ids = new Map()))
    if (!ids.has(id)) ids.set(id, 'pending')
    if (ids.size > 256) ids.delete(ids.keys().next().value!)
  }
  return offer
}

export function takeTaskPermission(session: PtySession, id: string) {
  const ids = offers.get(session.ws)
  const state = ids?.get(id)
  if (!ids || state !== 'pending') return state === 'running' ? 'running' : undefined
  ids.set(id, 'running')
  return () => {
    if (ids.has(id)) ids.set(id, 'done')
  }
}

const failed = 'PermissionRequest hook failed. Check the hook log.'
const denied = 'Permission denied by PermissionRequest hook'
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function refusal(result: HookExecutionResult): string | undefined {
  if (result.exitCode === 2) return denied
  if (result.exitCode !== 0 || result.outcome !== 'success') return failed
  let data: unknown = result.jsonOutput
  if (!data && result.stdout.trimStart().startsWith('{')) {
    try {
      data = JSON.parse(result.stdout)
    } catch {
      return failed
    }
  }
  if (data === undefined) return
  if (!record(data)) return failed
  if (data.continue === false || data.decision === 'block') return denied
  const output = data.hookSpecificOutput
  if (output === undefined) return
  if (!record(output) || output.hookEventName !== 'PermissionRequest') return failed
  const decision = output.decision
  if (decision === undefined) return
  if (!record(decision)) return failed
  if (decision.behavior === 'deny') return denied
  // Never silently run the original input if the hook required a rewrite.
  if (decision.behavior !== 'allow' || decision.updatedInput !== undefined || decision.updatedPermissions !== undefined)
    return 'Unsupported PermissionRequest decision. The tool was not run.'
}

/** No matching hook returns synchronously, preserving normal prompt timing. */
export function permissionCheck(
  session: PtySession,
  tool: string,
  input: Record<string, unknown>,
  id: string,
  active?: () => boolean | Promise<boolean>,
) {
  const hooks = matches(session, tool, input)
  if (!hooks.length) return
  const ws = session.ws
  const engine = session.engine
  const sessionId = nativeConversationIdentity(session) ?? session.id
  const deadline = performance.now() + 10_000
  return (async () => {
    for (const { hook, name } of hooks) {
      const timeoutMs = Math.floor(deadline - performance.now())
      if (timeoutMs < 1) return failed
      if (consumed.has(hook)) continue
      if (runningOnce.has(hook)) return 'A one-time permission hook is already running. Retry this tool.'
      if (hook.handler.once) runningOnce.add(hook)
      try {
        const result = await dispatchHook(
          session.id,
          hook.id,
          {
            hook_event_name: 'PermissionRequest',
            session_id: sessionId,
            cwd: session.cwd,
            tool_name: name,
            tool_input: input,
            tool_use_id: id,
          },
          ws,
          session.tokenId,
          { cwd: session.cwd },
          { timeoutMs },
        )
        // A tool, plan or durable task can disappear while a local hook runs.
        // Stop before consuming a one-shot hook or dispatching another command.
        if (active && !(await active())) return 'Permission request is no longer active'
        if (
          session.ws !== ws ||
          session.engine !== engine ||
          (nativeConversationIdentity(session) ?? session.id) !== sessionId
        )
          return 'Session changed during permission check'
        const reason = refusal(result)
        if (reason) return reason
        if (hook.handler.once) consumed.add(hook)
      } catch {
        return failed
      } finally {
        runningOnce.delete(hook)
      }
    }
  })()
}
