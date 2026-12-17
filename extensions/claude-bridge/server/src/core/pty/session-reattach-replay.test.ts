// A reattach ends with the list of what the server still holds for the
// session, so the client closes any card the server ended while it was away.
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'

const sent = vi.hoisted(() => [] as Record<string, unknown>[])
const calls = vi.hoisted(() => new Map<string, { sessionId: string }>())
vi.mock('./mcp-tasks', () => ({ drainMcpTasks: async () => {} }))
vi.mock('./session-cli-control', () => ({ sessionCliControl: () => undefined }))
vi.mock('./submission-receipts', () => ({ replaySubmissionReceipts: () => {} }))
vi.mock('./session-input-coordinator', () => ({ notifySessionAttachmentChanged: () => {} }))
vi.mock('../engine/engines', () => ({ engineOrLegacy: (engine: string) => engine }))
vi.mock('./engine-drivers', () => ({ engineDriver: () => ({}) }))
vi.mock('./image-progress', () => ({ resendImageProgress: () => {} }))
vi.mock('./session-io', () => ({
  resendSessionTitle: () => {},
  sendToClient: (_ws: unknown, frame: Record<string, unknown>) => void sent.push(frame),
}))
vi.mock('./session-mcp-call', () => ({ pendingMcpCalls: calls, resendUndeliveredMcpCalls: () => {} }))

it('re-offers open questions and then lists the questions and tool calls the session still holds', async () => {
  const { replayReattachedSession } = await import('./session-reattach-replay')
  calls.set('mine', { sessionId: 's1' })
  calls.set('other', { sessionId: 's2' })
  const session = {
    id: 's1',
    engine: 'claude',
    ws: {},
    pendingElicitations: new Map([['q1', { toolName: 't', message: 'm', requestedSchema: {} }]]),
  } as unknown as PtySession
  replayReattachedSession(session)
  expect(sent.map((frame) => frame.type)).toEqual(['elicitation:request', 'session:open-requests'])
  expect(sent[1]).toEqual({ type: 'session:open-requests', elicitations: ['q1'], mcpCalls: ['mine'] })
})
