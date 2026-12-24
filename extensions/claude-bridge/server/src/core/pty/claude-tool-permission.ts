// Claude asks for a tool's permission (in Accept edits or Manual) in its
// terminal dialog, where a chat user never sees it. Bridge's own
// PermissionRequest hook hears every such request. Bridge's own tools are
// decided by the host's gate, unless a hook asked for the person; any other
// tool (another MCP server's, a native one Bridge does not replace) goes on a
// permission card in the chat, with the reason of the hook that asked. The CLI
// keeps its dialog, so the request can be answered in either place, as the
// plan card is (claude-plan-approval.ts).
import type { PtySession } from '../types/pty'
import type { HookInputPayload } from '../hooks/types'
import { askInChat } from './chat-elicitation'
import { answerNativePlanApproval, PLAN_APPROVAL_TOOL } from './claude-plan-approval'
import { BRIDGE_TOOL_PREFIX } from '../hooks/tool-names'
import { bareTool } from '../hooks/call-key'
import { hookAskOn, noteConfirmed } from '../hooks/asked-calls'

const DENIED = 'The user denied this tool call in the chat.'

/** The line the card leads with: the command, path or address the tool acts on. */
function target(input: Record<string, unknown>): string {
  for (const key of ['command', 'file_path', 'notebook_path', 'path', 'url', 'pattern', 'query', 'prompt']) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

/** The CLI decided without the card (its own dialog, or the turn ended) and
 *  does not cancel Bridge's hook: withdraw the cards of that tool call, or
 *  every permission card when no call is named. Questions stay. */
export function endNativePermissions(session: PtySession, call?: { name: string; input: unknown }): void {
  const same = (input: unknown) => JSON.stringify(input ?? {}) === JSON.stringify(call?.input ?? {})
  for (const request of session.pendingElicitations.values()) {
    if (!request.permission) continue
    if (call && (request.toolName !== bareTool(call.name) || !same(request.permission.input))) continue
    request.reject(new Error('decided without the card'))
  }
}

const permissionDecision = (decision: object) => ({
  hookSpecificOutput: { hookEventName: 'PermissionRequest', decision },
})

/** The hook answer for a native permission request; undefined leaves the
 *  decision to the CLI's own dialog (answered there first, or the turn ended). */
export async function answerNativePermission(
  session: PtySession,
  payload: HookInputPayload,
  signal: AbortSignal,
): Promise<object | undefined> {
  const tool = typeof payload.tool_name === 'string' ? payload.tool_name : ''
  if (!tool) return undefined
  if (tool === PLAN_APPROVAL_TOOL) return answerNativePlanApproval(session, payload, signal)
  const raw = payload.tool_input
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  // Bridge's own tools (the shell, file edits) run in the host behind the
  // chat's permission policy, which asks on its own card when the policy says
  // so (mcp-call-pipeline.ts). The CLI's question would be a second one for
  // the same call, asked only in the terminal: it is answered here. A hook's
  // `ask` is not the policy's question: the policy of a chat in Bypass allows
  // everything, and there the CLI asks only for what a hook or an `ask` rule
  // wants confirmed. The person answers that here, and the host is told so.
  const own = tool.startsWith(BRIDGE_TOOL_PREFIX)
  const asked = hookAskOn(session, tool, input)
  if (own && !asked && payload.permission_mode !== 'bypassPermissions')
    return permissionDecision({ behavior: 'allow', updatedInput: input })
  // The CLI's own "don't ask again" choice, offered on the card as Always. For
  // Bridge's tools its rule would not stop the hook from asking again.
  const suggestions = !own && Array.isArray(payload.permission_suggestions) ? payload.permission_suggestions : []
  let answer
  try {
    answer = await askInChat(
      session,
      {
        toolName: bareTool(tool),
        message: target(input),
        permission: { input, always: suggestions.length > 0, ...asked },
      },
      // The CLI reports its own permission dialog (Notification permission_prompt).
      signal,
    )
  } catch {
    return undefined
  }
  if (answer.action !== 'accept') return permissionDecision({ behavior: 'deny', message: DENIED })
  if (own) noteConfirmed(session, tool, input)
  const always = answer.content?.always === true && suggestions.length > 0
  // The tool input goes back unchanged: the CLI drops an allow without it for
  // a tool that needs the person (claude-plan-approval.ts).
  return permissionDecision({
    behavior: 'allow',
    updatedInput: input,
    ...(always ? { updatedPermissions: suggestions } : {}),
  })
}
