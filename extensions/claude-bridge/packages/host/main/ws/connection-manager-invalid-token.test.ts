import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { WebSocketServer } from 'ws'
import { ConnectionManager } from './kaminide-tab'
import { TOKEN_REFUSED } from '@kamin/bridge-client/host'

// F8 (live acceptance of 1.0.181): a tab whose token the server refuses showed
// "Connecting…" forever. The refusal ends the reconnects and the tab says why.

let server: WebSocketServer | undefined
const managers: ConnectionManager[] = []
afterEach(async () => {
  managers.splice(0).forEach((m) => m.dispose())
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  server = undefined
})

it('keeps the structured refusal after the server closes and clears it on an explicit retry', async () => {
  server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  server.once('connection', socket => socket.once('message', () => {
    socket.send(JSON.stringify({ type: 'session:error', error: 'Reworded', engineRefusal: 'disabled', retry: false }))
    socket.close(1011, 'Session error')
  }))
  await new Promise(resolve => server!.once('listening', resolve))
  const port = (server.address() as { port: number }).port
  const window = { isDestroyed: () => false, webContents: { send: vi.fn() } }
  const tab = new ConnectionManager({ serverUrl: `ws://127.0.0.1:${port}`, token: 'local' } as any, window as any, 'tab')
  managers.push(tab)
  tab.connect()
  await vi.waitFor(() => expect(tab.getExtendedState()).toMatchObject({
    status: 'error', error: 'Reworded', engineRefusal: 'disabled', closeCode: 1011,
  }))
  tab.connect()
  expect(tab.getExtendedState().engineRefusal).toBeUndefined()
})

it('stops on a refused token and shows the refusal instead of reconnecting', async () => {
  let attempts = 0
  server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  server.on('connection', (socket) => {
    attempts++
    // As the server does it (sendSessionError): the error frame, then the close.
    socket.on('message', () => {
      socket.send(JSON.stringify({ type: 'session:error', error: 'Invalid token', fatal: true }))
      socket.close(4001, 'Invalid token')
    })
  })
  await new Promise((resolve) => server!.once('listening', resolve))
  const port = (server.address() as { port: number }).port
  const window = { isDestroyed: () => false, webContents: { send: vi.fn() } }
  const tab = new ConnectionManager({ serverUrl: `ws://127.0.0.1:${port}`, token: 'wrong', engine: 'claude' } as any, window as any, 'tab')
  managers.push(tab)
  tab.connect()
  await vi.waitFor(() => expect(tab.getExtendedState()).toMatchObject({ status: 'error', error: TOKEN_REFUSED }), { timeout: 5_000 })
  // No retry follows: the first reconnect would come within 250 ms.
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  expect(attempts).toBe(1)
  expect(tab.getExtendedState().status).toBe('error')
  // An explicit retry is the user's choice and tries again.
  tab.connect()
  await vi.waitFor(() => expect(attempts).toBe(2), { timeout: 5_000 })
})
