import { randomUUID } from 'node:crypto'
import type { PtySession } from './types'
import type { EngineDriver } from './engine-driver'
import type { ElicitationResult } from '../types/elicitation'
import { sendToClient } from './session-io'
import { eventBus } from '../events/bus'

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
      await driver.planModeGateway(session, 'plan', signal)
      return text('Native plan mode confirmed. Only read-only tools are permitted.')
    }
    if (session.launchConfig?.permissionMode !== 'plan')
      return text('Enter plan mode before requesting approval.', true)
    if (typeof input.plan !== 'string' || !input.plan.trim()) return text('A nonempty plan is required.', true)
    if ([...session.pendingElicitations.values()].some((request) => request.toolName === 'ExitPlanMode'))
      return text('Another plan is awaiting approval.', true)
    const conversationId = session.cliConversationId
    const requestId = randomUUID()
    const answer = await new Promise<ElicitationResult>((resolve, reject) => {
      const cleanup = () => {
        session.pendingElicitations.delete(requestId)
        signal.removeEventListener('abort', abort)
      }
      const abort = () => {
        cleanup()
        reject(signal.reason)
      }
      session.pendingElicitations.set(requestId, {
        toolName: 'ExitPlanMode',
        message: input.plan as string,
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
      sendToClient(session.ws, {
        type: 'elicitation:request',
        requestId,
        toolName: 'ExitPlanMode',
        message: input.plan as string,
      })
      eventBus.emit('elicitation:pending', { sessionId: session.id, requestId, message: input.plan as string })
    })
    signal.throwIfAborted()
    if (answer.action !== 'accept') return text('Plan not approved. Remain in plan mode; writing is prohibited.')
    if (session.cliConversationId !== conversationId || session.launchConfig?.permissionMode !== 'plan')
      return text('The native conversation or mode changed while approval was pending. Request approval again.', true)
    await driver.planModeGateway(session, 'acceptEdits', signal)
    return text('Plan approved and native accept-edits mode confirmed. You may execute the approved plan.')
  } catch (error) {
    return text(
      `Plan operation did not complete: ${error instanceof Error ? error.message : String(error)}. Check the displayed native mode before proceeding.`,
      true,
    )
  }
}
