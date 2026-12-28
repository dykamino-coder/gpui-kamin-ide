// A reattach ends with the list of what the server still holds for the
// session, so the client closes any card the server ended while it was away.
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'

const sent = vi.hoisted(() => [] as Record<string, unknown>[])
const calls = vi.hoisted(() => new Map<string, { sessionId: string }>())
vi.mock('./mcp-tasks', () => ({ drainMcpTasks: async () => {}, mcpTasks: { working: async () => [] } }))
vi.mock('./session-cli-control', () => ({ sessionCliControl: () => undefined }))
vi.mock('./submission-receipts', () => ({
  replaySubmissionReceipts: () => {},
  submissionReceiptIds: () => ['accepted'],
}))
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
    pendingElicitations: new Map([
      ['q1', { toolName: 't', message: 'zel: m', requestedSchema: {}, connector: { name: 'zel', message: 'm' } }],
    ]),
  } as unknown as PtySession
  replayReattachedSession(session)
  // A held call is asked about: a relaunched app reports none and names its process (mcp-call-report.ts).
  expect(sent.map((frame) => frame.type)).toEqual([
    'session:submission',
    'elicitation:request',
    'session:open-requests',
    'commands:request',
  ])
  // First of all, what the session has accepted: the client resends only the rest.
  expect(sent[0]).toMatchObject({ id: '', known: ['accepted'], receiptWindow: expect.any(String) })
  expect(sent[1]).toMatchObject({ message: 'zel: m', connector: { name: 'zel', message: 'm' } })
  expect(sent[2]).toEqual({ type: 'session:open-requests', elicitations: ['q1'], mcpCalls: ['mine'] })
})

it('asks nothing about commands when the session holds no tool call', async () => {
  const { replayReattachedSession } = await import('./session-reattach-replay')
  sent.length = 0
  calls.clear()
  replayReattachedSession({
    id: 's1',
    engine: 'claude',
    ws: {},
    pendingElicitations: new Map(),
  } as unknown as PtySession)
  expect(sent.map((frame) => frame.type)).toEqual(['session:submission', 'session:open-requests'])
})
