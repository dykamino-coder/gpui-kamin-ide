// What a Bridge tool call offers the client with `mcp:call`: the permission
// offer and the post hooks the client can run (PP-1, client-post-hooks.ts).
// Kept apart from the skip side, which every engine relay imports: building an
// offer reaches the session core (hook payloads, permissions).
import type { PostHookCall } from '@kamin/bridge-contracts/hook-decision'
import type { PtySession } from '../types/pty'
import { confirmedOffer } from './asked-calls'
import { basePayload } from './bridge-hook-run'
import { runsInBackground } from './hook-capabilities'
import { relayCondition } from './hook-condition'
import { offerTaskPermission, permissionOffer } from './permission-request'
import { listSession, onlyEngine, registeredBy } from './registry'
import { resultNeedsHook } from './stopped-call-notice'
import { componentAuthorization } from '../pty/component-authorization'
import { offerPost } from './post-once'
import { clientHookOperations } from './client-post-hooks'
import { BRIDGE_TOOL_PREFIX, matcherAccepts, matcherForCli, payloadForHook } from './tool-names'

export { noteClientRan, noteClientResult } from './client-post-hooks'

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
const POST_EVENTS = new Set(['PostToolUse', 'PostToolUseFailure'])

/** The post hooks of `tool` that the client can run: local command hooks of
 *  this session's engine whose matcher and condition accept the call. */
export function postHookOffer(session: PtySession, id: string, tool: string, input: Record<string, unknown>) {
  // A client that does not run post hooks (older than PP-1) would drop them: the relay keeps them (PP-4).
  if (!clientHookOperations(session).includes('post-tool')) return {}
  // The host only authorizes these calls. The engine relay sees the published result.
  if (tool === 'ListWorkspaceSkills' || componentAuthorization.has(input)) return {}
  const cliName = BRIDGE_TOOL_PREFIX + tool
  const context = { cwd: session.cwd || session.host?.home, home: session.host?.home, bashHome: session.host?.home }
  const postHooks: PostHookCall[] = []
  for (const hook of listSession(session.id)) {
    const handler = hook.handler
    if (!POST_EVENTS.has(hook.event) || !registeredBy(session, hook) || hook.blockedReason || hook.retired) continue
    if (handler.type !== 'command' || hook.effectiveHost !== 'local') continue
    if (runsInBackground(handler)) continue
    const named = matcherAccepts(matcherForCli(hook.event, hook.matcher), cliName) || matcherAccepts(hook.matcher, tool)
    if (!named || (handler.if !== undefined && !relayCondition(handler.if, tool, [cliName], input, context))) continue
    if (!offerPost(hook, id, tool, input)) continue
    postHooks.push({
      hookId: hook.id,
      engine: onlyEngine(hook),
      event: hook.event as PostHookCall['event'],
      command: handler.command,
      ...(handler.args ? { args: handler.args } : {}),
      ...(handler.shell ? { shell: handler.shell } : {}),
      ...(hook.source.kind === 'plugin' ? { pluginId: hook.source.pluginId } : {}),
      ...(hook.codexToolHook || (hook.source.kind === 'plugin' && hook.source.client && !hook.antigravityHook)
        ? { codexToolHook: { source: hook.source.kind, matcher: hook.matcher, handler: hook.handler } }
        : {}),
      timeoutMs: (handler.timeout ?? DEFAULT_TIMEOUT_MS / 1000) * 1000,
      required: resultNeedsHook(session, hook),
      payload: payloadForHook(hook.matcher, { ...basePayload(session, hook.event), tool_name: cliName }),
    })
  }
  return postHooks.length ? { postHooks } : {}
}

/** Everything a Bridge tool call offers the client: the person's answer to a hook, the permission and post hooks. */
export function hookOffer(session: PtySession, id: string, tool: string, input: Record<string, unknown>) {
  return {
    ...confirmedOffer(session, id, tool, input),
    ...permissionOffer(session, tool),
    ...postHookOffer(session, id, tool, input),
  }
}

/** A durable task's offer (mcp-tasks.ts): its permission and the post hooks, so a
 *  background command's result is masked on the client as a foreground one is. */
export function taskOffer(
  session: PtySession,
  task: { taskId: string; toolName: string; input: Record<string, unknown> },
) {
  return {
    ...confirmedOffer(session, task.taskId, task.toolName, task.input),
    ...offerTaskPermission(session, task.taskId, task.toolName),
    ...postHookOffer(session, task.taskId, task.toolName, task.input),
  }
}
