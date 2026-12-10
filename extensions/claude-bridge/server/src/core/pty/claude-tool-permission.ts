// Claude asks for a tool's permission (a command in Accept edits, any tool in
// Manual) in its terminal dialog, where a chat user never sees it. Bridge's own
// PermissionRequest hook puts the request on a permission card in the chat as
// well; the CLI keeps its dialog, so the request can be answered in either
// place, as the plan card is (claude-plan-approval.ts).
import type { PtySession } from './types'
import type { HookInputPayload } from '../hooks/types'
import { askInChat } from './chat-elicitation'
import { answerNativePlanApproval, PLAN_APPROVAL_TOOL } from './claude-plan-approval'

const DENIED = 'The user denied this tool call in the chat.'

/** The line the card leads with: the command, path or address the tool acts on. */
function target(input: Record<string, unknown>): string {
  for (const key of ['command', 'file_path', 'notebook_path', 'path', 'url', 'pattern', 'query', 'prompt']) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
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
  // The CLI's own "don't ask again" choice, offered on the card as Always.
  const suggestions = Array.isArray(payload.permission_suggestions) ? payload.permission_suggestions : []
  let answer
  try {
    answer = await askInChat(
      session,
      { toolName: tool, message: target(input), permission: { input, always: suggestions.length > 0 } },
      // The CLI reports its own permission dialog (Notification permission_prompt).
      signal,
    )
  } catch {
    return undefined
  }
  if (answer.action !== 'accept') return permissionDecision({ behavior: 'deny', message: DENIED })
  const always = answer.content?.always === true && suggestions.length > 0
  // The tool input goes back unchanged: the CLI drops an allow without it for
  // a tool that needs the person (claude-plan-approval.ts).
  return permissionDecision({
    behavior: 'allow',
    updatedInput: input,
    ...(always ? { updatedPermissions: suggestions } : {}),
  })
}
