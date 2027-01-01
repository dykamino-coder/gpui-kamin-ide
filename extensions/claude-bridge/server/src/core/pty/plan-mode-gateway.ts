import { randomUUID } from 'node:crypto'
import { permissionCheck } from '../hooks/permission-request'
import type { PtySession } from '../types/pty'
import type { EngineDriver } from './engine-driver'
import { approvedMode, askPlanApproval, notePlanMode, planAwaitingApproval } from './plan-approval'
import { errorText } from '@kamin/bridge-contracts/error-text'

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
  const conversationId = session.cliConversationId
  const change = driver.planModeGateway.bind(driver)
  async function confirmMode(mode: string) {
    await change(session, mode, signal)
    signal.throwIfAborted()
    if (session.cliConversationId !== conversationId || session.launchConfig?.permissionMode !== mode)
      throw new Error('The current conversation did not confirm the requested mode')
  }
  try {
    signal.throwIfAborted()
    if (name === 'EnterPlanMode') {
      const before = session.launchConfig?.permissionMode
      await confirmMode('plan')
      notePlanMode(session, before, 'plan')
      return text('Native plan mode confirmed. Only read-only tools are permitted.')
    }
    if (session.launchConfig?.permissionMode !== 'plan')
      return text('Enter plan mode before requesting approval.', true)
    if (typeof input.plan !== 'string' || !input.plan.trim()) return text('A nonempty plan is required.', true)
    if (planAwaitingApproval(session)) return text('Another plan is awaiting approval.', true)
    const active = () =>
      !signal.aborted &&
      !session.teardown &&
      session.cliConversationId === conversationId &&
      session.launchConfig?.permissionMode === 'plan' &&
      !planAwaitingApproval(session)
    const check = permissionCheck(session, 'ExitPlanMode', input, randomUUID(), active)
    if (check) {
      const blocked = await check
      signal.throwIfAborted()
      if (blocked) return text(blocked, true)
      if (!active()) return text('Plan approval changed while checking permission. Request approval again.', true)
    }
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
    await confirmMode(mode)
    return text(`Plan approved and native ${mode} mode confirmed. You may execute the approved plan.`)
  } catch (error) {
    return text(
      `Plan operation did not complete: ${errorText(error)}. Check the displayed native mode before proceeding.`,
      true,
    )
  }
}
