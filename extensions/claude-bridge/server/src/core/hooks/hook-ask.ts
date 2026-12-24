// A PreToolUse hook answered `ask`: the person decides on the chat's permission
// card. An engine without its own hook transport (ChatGPT) waits for it at the
// MCP gateway, before the call reaches the client; Antigravity waits in its own
// hook. The client still applies its rules afterwards, without a second card
// for this call (asked-calls.ts).
import { askInChat } from '../pty/chat-elicitation'
import { noteConfirmed } from './asked-calls'
import type { PtySession } from '../types/pty'

/** Why the call must not run; undefined when the person allowed it. */
export async function askForHook(
  session: PtySession,
  tool: string,
  input: Record<string, unknown>,
  reason: string | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (session.launchConfig?.workspacePermission === 'dontAsk')
    return `the hook asks for a confirmation, and this chat is set not to ask${reason ? ` (${reason})` : ''}`
  try {
    const answer = await askInChat(
      session,
      {
        toolName: tool,
        message: reason || `A hook asks to confirm ${tool}`,
        permission: { input, always: false, ...(reason ? { reason } : {}) },
      },
      signal,
      { notificationType: 'permission_prompt', message: `A hook asks to confirm ${tool}` },
    )
    if (answer.action !== 'accept') return 'the user denied the confirmation the hook asked for'
    noteConfirmed(session, tool, input)
    return undefined
  } catch {
    return 'the confirmation the hook asked for was not answered'
  }
}
