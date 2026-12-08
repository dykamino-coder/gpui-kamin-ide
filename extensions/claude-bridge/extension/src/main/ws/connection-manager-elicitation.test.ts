import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './connection-manager'

// An elicitation is answered once, by the session that asked it, and the
// answer leaves a receipt for the card.

const managers: ConnectionManager[] = []
afterEach(() => managers.splice(0).forEach(m => m.dispose()))

it('answers only a request this session asked, once, with a receipt', () => {
  const publish = vi.fn(), frames: any[] = []
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any,
    { webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  const internal = manager as any
  internal.ws = { readyState: 1, send: (frame: string) => frames.push(JSON.parse(frame)), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() }
  internal.dispatchMessage({ type: 'session:created', sessionId: 'session' })
  internal.dispatchMessage({ type: 'elicitation:request', requestId: 'asked', toolName: 'Tool', message: '?' })
  const answers = () => frames.filter(frame => frame.type === 'elicitation:response')
  const receipts = () => publish.mock.calls.filter(([channel]) => channel === 'elicitation-resolved').map(call => call.slice(1))
  expect(manager.respondElicitation('foreign', 'accept')).toBe(false)
  expect(answers()).toEqual([])
  expect(manager.respondElicitation('asked', 'accept', { response: 'yes' })).toBe(true)
  expect(manager.respondElicitation('asked', 'deny')).toBe(false)
  expect(answers()).toEqual([{ type: 'elicitation:response', requestId: 'asked', action: 'accept', content: { response: 'yes' } }])
  expect(receipts()).toEqual([['tab', { requestId: 'asked' }]])
})
