// Claude's native ExitPlanMode asks for permission in its terminal ("Exit plan
// mode?"), where a chat user never sees it. Bridge's own PermissionRequest hook
// for that tool puts the plan card into the chat as well; the CLI keeps its own
// dialog, so the plan can be approved in either place. A chat approval leaves
// Plan for the mode the chat had before it (or the mode picked in the menu).
import { forgetWrittenPlan, writtenPlan } from './claude-plan-file'
import { engineOrLegacy } from '../engine/engines'
import type { PtySession } from '../types/pty'
import type { HookInputPayload } from '../hooks/types'
import { approvedMode, askPlanApproval, settlePlanApproval } from './plan-approval'
import { isClaudeMode, launchedClaudeMode, noteClaudeModeSet } from './claude-permissions'

/** The tool whose permission request is a plan approval (the plan card). */
export const PLAN_APPROVAL_TOOL = 'ExitPlanMode'

const NOT_APPROVED =
  'The user did not approve the plan. Stay in plan mode: do not edit files or run commands that change anything. ' +
  'Ask what to change, or present a revised plan.'

/** The hook answer for a native plan approval; undefined leaves the decision
 *  to the CLI's own dialog (a subagent's request, or the CLI answered first). */
export async function answerNativePlanApproval(
  session: PtySession,
  payload: HookInputPayload,
  signal: AbortSignal,
): Promise<object | undefined> {
  if (engineOrLegacy(session.engine) !== 'claude') return undefined
  if (payload.tool_name !== PLAN_APPROVAL_TOOL || payload.agent_id || session.isSubAgent) return undefined
  const input = payload.tool_input as { plan?: unknown } | undefined
  const plan =
    typeof input?.plan === 'string' && input.plan.trim()
      ? input.plan
      : (writtenPlan(session) ?? 'Claude wants to exit plan mode.')
  // A new plan replaces one the CLI no longer waits for (refused in its Console).
  endNativePlanApproval(session)
  let answer
  try {
    answer = await askPlanApproval(session, plan, signal)
  } catch {
    return undefined // answered in the Console, or the turn ended
  }
  if (answer.action !== 'accept')
    return {
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: NOT_APPROVED } },
    }
  const fallback = launchedClaudeMode(session)
  const mode = approvedMode(
    session,
    answer,
    (m) => isClaudeMode(m) && m !== 'plan',
    fallback && fallback !== 'plan' ? fallback : 'default',
  )
  noteClaudeModeSet(session, payload, mode)
  // The CLI drops a hook's allow for a tool that needs the person (ExitPlanMode
  // does) unless it carries the tool input; it goes back unchanged.
  return {
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: {
        behavior: 'allow',
        updatedInput: input ?? {},
        updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }],
      },
    },
  }
}

/** The turn ended: no plan of it waits for approval any more. */
export function endNativePlanApproval(session: PtySession): void {
  // A delayed Claude Stop can arrive while another engine owns the plan card.
  if (engineOrLegacy(session.engine) !== 'claude') return
  forgetWrittenPlan(session)
  settlePlanApproval(session, { action: 'dismiss' })
}
