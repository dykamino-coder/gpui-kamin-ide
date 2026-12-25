import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'

// An elicitation is answered once, by the session that asked it, and the
// answer leaves a receipt for the card.

const managers: ConnectionManager[] = []
afterEach(() => {
  managers.splice(0).forEach(m => m.dispose())
  vi.useRealTimers()
})

it('answers only a request this session asked, once, with a receipt', () => {
  const publish = vi.fn(), frames: any[] = []
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any,
    { webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  const internal = manager as any
  internal.session.link.adopt({ readyState: 1, send: (frame: string) => frames.push(JSON.parse(frame)), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() })
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'session' })
  internal.session.dispatchMessage({ type: 'elicitation:request', requestId: 'asked', toolName: 'Tool', message: '?' })
  const answers = () => frames.filter(frame => frame.type === 'elicitation:response')
  const receipts = () => publish.mock.calls.filter(([channel]) => channel === 'elicitation-resolved').map(call => call.slice(1))
  expect(manager.respondElicitation('foreign', 'accept')).toBe('unknown')
  expect(answers()).toEqual([])
  expect(manager.respondElicitation('asked', 'accept', { response: 'yes' })).toBe('answered')
  expect(manager.respondElicitation('asked', 'deny')).toBe('unknown')
  expect(answers()).toEqual([{ type: 'elicitation:response', requestId: 'asked', action: 'accept', content: { response: 'yes' } }])
  expect(receipts()).toEqual([['tab', { requestId: 'asked' }]])
})

it.each(['codex', 'claude', 'antigravity'])('%s queues an answer during a ten-second outage and delivers it once on reattach', (engine) => {
  vi.useFakeTimers()
  const publish = vi.fn(), frames: any[] = []
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any,
    { webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  const internal = manager as any
  internal.session.link.adopt({ readyState: 1, send: (frame: string) => frames.push(JSON.parse(frame)), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() })
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'session', engine })
  internal.session.dispatchMessage({ type: 'elicitation:request', requestId: 'asked', toolName: 'Tool', message: '?' })
  internal.session.ws.readyState = 3
  manager.respondElicitation('asked', 'accept', { response: 'yes' })
  const channel = (name: string) => publish.mock.calls.filter(([c]) => c === name).map(call => call.slice(1))
  expect(channel('elicitation-resolved')).toEqual([])
  expect(channel('question-undelivered')).toEqual([])
  vi.advanceTimersByTime(10_000)
  internal.session.ws.readyState = 1
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'session', reattached: true, engine })
  internal.session.dispatchMessage({ type: 'elicitation:request', requestId: 'asked', toolName: 'Tool', message: '?' })
  internal.session.dispatchMessage({ type: 'session:open-requests', elicitations: ['asked'], mcpCalls: [] })
  expect(frames.filter(frame => frame.type === 'elicitation:response')).toHaveLength(1)
  expect(channel('elicitation-resolved')).toEqual([['tab', { requestId: 'asked' }]])
  expect(channel('elicitation-request')).toHaveLength(1)
  internal.session.dispatchMessage({ type: 'elicitation:resolved', requestId: 'asked' })
  internal.session.dispatchMessage({ type: 'session:open-requests', elicitations: [], mcpCalls: [] })
  expect(frames.filter(frame => frame.type === 'elicitation:response')).toHaveLength(1)
  vi.useRealTimers()
})

it("carries an engine's permission request to the card with the tool's input", () => {
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any,
    { webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  const internal = manager as any
  internal.session.link.adopt({ readyState: 1, send: vi.fn(), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() })
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'session' })
  const permission = { input: { command: 'echo perm-check' }, always: true }
  internal.session.dispatchMessage({ type: 'elicitation:request', requestId: 'perm', toolName: 'Bash', message: 'echo perm-check', permission })
  const cards = publish.mock.calls.filter(([channel]) => channel === 'elicitation-request').map(call => call.slice(1))
  expect(cards).toEqual([['tab', expect.objectContaining({ requestId: 'perm', toolName: 'Bash', permission })]])
})

it("a new server session drops the cards the old one asked; a reattach to the same session keeps them", () => {
  // Found live 10.12: after the stand's server was replaced, the chat resumed
  // on a new session but the old server's question card stayed on screen.
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any,
    { webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  const internal = manager as any
  internal.session.link.adopt({ readyState: 1, send: vi.fn(), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() })
  const receipts = () => publish.mock.calls.filter(([channel]) => channel === 'elicitation-resolved').map(call => call.slice(1))
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'first' })
  internal.session.dispatchMessage({ type: 'elicitation:request', requestId: 'old', toolName: 'Tool', message: '?' })
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'first', reattached: true })
  expect(receipts()).toEqual([])
  // The reattach lists what the server still asks; a question it ended while the socket was away closes.
  internal.session.dispatchMessage({ type: 'elicitation:request', requestId: 'ended', toolName: 'Tool', message: '?' })
  internal.session.dispatchMessage({ type: 'session:open-requests', elicitations: ['old'], mcpCalls: [] })
  expect(receipts()).toEqual([['tab', { requestId: 'ended', closed: 'connection-lost' }]])
  publish.mockClear()
  internal.session.dispatchMessage({ type: 'session:created', sessionId: 'second' })
  expect(receipts()).toEqual([['tab', { requestId: 'old', closed: 'connection-lost' }]])
  expect(manager.respondElicitation('old', 'accept')).toBe('unknown')
})
