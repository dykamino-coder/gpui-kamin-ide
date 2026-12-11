import type { PtySession } from '../types/pty'
import type { EngineDriver } from './engine-driver'
import { approvedMode, askPlanApproval, notePlanMode, planAwaitingApproval } from './plan-approval'

export const GATEWAY_PLAN_TOOLS = [
  {
    name: 'EnterPlanMode',
    description: 'Enter read-only planning. Wait for native confirmation before proceeding.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'ExitPlanMode',
    description:
      'Present the plan for explicit user approval. Write permission changes only after approval and native confirmation. A denied plan remains read-only.',
    inputSchema: {
      type: 'object',
      properties: { plan: { type: 'string', description: 'The complete plan for user review.' } },
      required: ['plan'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
]

export async function runPlanModeTool(
  session: PtySession,
  driver: EngineDriver,
  name: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
) {
  const text = (message: string, isError = false) => ({
    content: [{ type: 'text', text: message }],
    ...(isError ? { isError } : {}),
  })
  if (!driver.planModeGateway) return text('This driver does not provide gateway plan approval.', true)
  try {
    signal.throwIfAborted()
    if (name === 'EnterPlanMode') {
      const before = session.launchConfig?.permissionMode
      await driver.planModeGateway(session, 'plan', signal)
      notePlanMode(session, before, 'plan')
      return text('Native plan mode confirmed. Only read-only tools are permitted.')
    }
    if (session.launchConfig?.permissionMode !== 'plan')
      return text('Enter plan mode before requesting approval.', true)
    if (typeof input.plan !== 'string' || !input.plan.trim()) return text('A nonempty plan is required.', true)
    if (planAwaitingApproval(session)) return text('Another plan is awaiting approval.', true)
    const conversationId = session.cliConversationId
    const answer = await askPlanApproval(session, input.plan, signal)
    signal.throwIfAborted()
    if (answer.action !== 'accept') return text('Plan not approved. Remain in plan mode; writing is prohibited.')
    if (session.cliConversationId !== conversationId || session.launchConfig?.permissionMode !== 'plan')
      return text('The native conversation or mode changed while approval was pending. Request approval again.', true)
    // Back to the mode before Plan (or the one the user picked instead).
    const mode = approvedMode(
      session,
      answer,
      (m) => !session.permissionModes || session.permissionModes.includes(m),
      'acceptEdits',
    )
    await driver.planModeGateway(session, mode, signal)
    return text(`Plan approved and native ${mode} mode confirmed. You may execute the approved plan.`)
  } catch (error) {
    return text(
      `Plan operation did not complete: ${error instanceof Error ? error.message : String(error)}. Check the displayed native mode before proceeding.`,
      true,
    )
  }
}
