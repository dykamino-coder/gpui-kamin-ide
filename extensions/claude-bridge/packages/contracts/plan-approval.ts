// The plan card's answers. The card sends them, the extension returns them as
// the result of the waiting plan call, and an approval also restores the policy
// that preceded Plan. One owner, so the two sides cannot drift apart.
import { planAnswerMessage } from '@kamin/bridge-client/transcript'

export const PLAN_APPROVED = 'Approved'
export const PLAN_REJECTED = 'Rejected'
export const PLAN_TOOL = 'ExitPlanMode'

/** The message that says no to a plan whose call has ended; the chat stays in Plan. */
export const rejectedPlanMessage = (plan: string): string =>
  planAnswerMessage(plan, 'I do not approve the plan. Do not carry it out. Ask me what to change, or propose another one.')

/** The message that carries the approval of a plan whose call has ended.
 *  `ready`: the chat has left Plan. */
export const approvedPlanMessage = (plan: string, ready: boolean): string =>
  planAnswerMessage(plan, `I approve the plan. ${ready ? 'Carry it out.' : 'Request the approval again.'}`)
