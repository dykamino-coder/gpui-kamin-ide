import { observeClaudePermission } from '../pty/claude-permissions'
import { endNativePlanApproval } from '../pty/claude-plan-approval'
import { endNativePermissions } from '../pty/claude-tool-permission'
import { peekInstructionUpdate } from '../pty/instruction-note'
import type { PtySession } from '../types/pty'
import { observeSessionEndFired } from './session-end'
import type { HookInputPayload, RegisteredHook } from './types'

/** Bridge's own no-op hook of a status event: nothing to run, and its firing says
 *  what the CLI does. Returns what the CLI adds to the turn, if anything. */
export function observeBridgeHook(
  session: PtySession,
  hook: RegisteredHook,
  event: string,
  payload: HookInputPayload,
  relayed: boolean,
): object | undefined {
  // The CLI runs every SessionEnd matcher together: this call proves the
  // user's SessionEnd hooks were started (session-end.ts).
  if (event === 'SessionEnd') observeSessionEndFired(session, payload.reason)
  if (hook.event !== event) return undefined
  // A finished turn waits for no plan approval or tool permission any more.
  if (event === 'Stop' && !payload.agent_id) {
    endNativePlanApproval(session)
    endNativePermissions(session)
  }
  if (payload.hook_event_name === event && relayed) observeClaudePermission(session, payload)
  if (event !== 'UserPromptSubmit') return undefined
  // Bridge's own prompt hook carries what this turn owes the model from
  // Bridge: the CLI adds it as hook context, its channel for system text.
  const update = peekInstructionUpdate(session, typeof payload.prompt === 'string' ? payload.prompt : '')
  if (!update) return undefined
  const output = { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: update.text } }
  update.accepted()
  return output
}
