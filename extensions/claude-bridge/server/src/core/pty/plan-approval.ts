// The plan a chat asks the user to approve: one card in the chat, whatever the
// engine. Claude's native ExitPlanMode reaches it through Bridge's own
// PermissionRequest hook (claude-plan-approval.ts), the gateway engines through
// their ExitPlanMode tool (plan-mode-gateway.ts). An approval returns the chat
// to the mode it had before Plan, or to the mode the user picked instead.
import { randomUUID } from 'node:crypto'
import type { PtySession } from './types'
import type { ElicitationResult } from '../types/elicitation'
import { sendToClient } from './session-io'
import { eventBus } from '../events/bus'
import { runObservedLifecycle } from '../hooks/bridge-lifecycle'

const PLAN_TOOL = 'ExitPlanMode'
const beforePlan = new WeakMap<PtySession, string>()

/** A mode report: entering Plan remembers the mode it left. Leaving Plan
 *  another way (the Console, the mode menu) settles a plan still on screen. */
export function notePlanMode(session: PtySession, previous: string | undefined, current: string): void {
  if (current === 'plan' && previous && previous !== 'plan') beforePlan.set(session, previous)
  if (previous === 'plan' && current !== 'plan')
    settlePlanApproval(session, { action: 'accept', content: { mode: current } })
}

/** The mode the chat had when it entered Plan, if Bridge saw it. */
export function modeBeforePlan(session: PtySession): string | undefined {
  return beforePlan.get(session)
}

/** The mode an approval leaves Plan for: the one the user picked, else the
 *  mode before Plan, else `fallback`. */
export function approvedMode(
  session: PtySession,
  answer: ElicitationResult,
  allowed: (mode: string) => boolean,
  fallback: string,
): string {
  const picked = answer.content?.mode
  if (typeof picked === 'string' && picked !== 'plan' && allowed(picked)) return picked
  const before = beforePlan.get(session)
  return before && allowed(before) ? before : fallback
}

export function planAwaitingApproval(session: PtySession): boolean {
  return [...(session.pendingElicitations?.values() ?? [])].some((request) => request.toolName === PLAN_TOOL)
}

/** Shows the plan card in the chat and waits for its answer. The card is
 *  re-sent on reattach (pendingElicitations) and withdrawn from the chat when
 *  the question ends without an answer from it. */
export function askPlanApproval(session: PtySession, plan: string, signal: AbortSignal): Promise<ElicitationResult> {
  const requestId = randomUUID()
  return new Promise<ElicitationResult>((resolve, reject) => {
    const cleanup = () => {
      session.pendingElicitations.delete(requestId)
      signal.removeEventListener('abort', abort)
      // An answer from the chat settled its card already; any other end
      // (aborted, approved in the Console or the menu) withdraws it there.
      sendToClient(session.ws, { type: 'elicitation:resolved', requestId })
    }
    const abort = () => {
      cleanup()
      reject(signal.reason)
    }
    if (signal.aborted) return reject(signal.reason)
    session.pendingElicitations.set(requestId, {
      toolName: PLAN_TOOL,
      message: plan,
      createdAt: Date.now(),
      resolve: (result) => {
        cleanup()
        resolve(result)
      },
      reject: (error) => {
        cleanup()
        reject(error)
      },
    })
    signal.addEventListener('abort', abort, { once: true })
    sendToClient(session.ws, { type: 'elicitation:request', requestId, toolName: PLAN_TOOL, message: plan })
    eventBus.emit('elicitation:pending', { sessionId: session.id, requestId, message: plan })
    // The engine waits for the user's permission: Notification (permission_prompt).
    void runObservedLifecycle(session, {
      event: 'Notification',
      notificationType: 'permission_prompt',
      message: 'A plan is waiting for your approval',
    })
  })
}

/** Answers the plan awaiting approval from outside its card. */
export function settlePlanApproval(session: PtySession, result: ElicitationResult): boolean {
  for (const request of session.pendingElicitations?.values() ?? []) {
    if (request.toolName !== PLAN_TOOL) continue
    request.resolve(result)
    return true
  }
  return false
}
