import { afterEach, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import type { AddressInfo } from 'node:net'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('./mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('./mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('./sync/sync-client', () => ({
  syncUserData: vi.fn(async () => ({ ok: true })), syncProjectData: vi.fn(async () => ({ ok: true })),
  resetSyncTimers: vi.fn(), refreshComponents: vi.fn(async () => {}),
}))
import { TabManager } from './tab-manager'
import type { ConnectionConfig } from '../shared/types'

// The Bridge server restarts: its sessions are gone and every tab reconnects by
// itself. Only chats the user sees, or that something waits on, start an engine.

/** A server that runs a session per conversation until it stops. `lazy`: it knows attachOnly. */
class Server {
  private static next = 0
  readonly generation = ++Server.next
  started: string[] = []
  asleep: string[] = []
  sent: Array<[string, string]> = []
  private readonly running = new Map<string, WebSocket>()
  private readonly opened = new Map<string, WebSocket>()
  private constructor(private readonly wss: WebSocketServer, lazy: boolean) {
    wss.on('connection', socket => socket.on('message', raw => {
      const frame = JSON.parse(String(raw))
      if (frame.type === 'session:ping') return void socket.send(JSON.stringify({ type: 'session:pong' }))
      if (frame.type === 'session:submitText') return void this.sent.push([[...this.running, ...this.opened].find(([, held]) => held === socket)![0], frame.data])
      if (frame.type === 'session:end') return void socket.send(JSON.stringify({ type: 'session:handoff', sessionId: `${[...this.opened].find(([, held]) => held === socket)?.[0]}-asleep`, transferable: [] }))
      if (frame.type !== 'session:resume') return
      const id = frame.conversationId as string
      if (lazy && frame.startAsleep && !this.running.has(id)) {
        this.asleep.push(id)
        this.opened.set(id, socket)
        const sessionId = `${id}-asleep`
        socket.send(JSON.stringify({ type: 'session:created', sessionId, cliPending: true }))
        return void socket.send(JSON.stringify({ type: 'session:activity', sessionId, hookDriven: true, rawTitle: '', isWorking: false, promptReady: true, hibernation: 'asleep' }))
      }
      if (lazy && frame.attachOnly && !this.running.has(id)) return void socket.send(JSON.stringify({ type: 'session:not-running' }))
      this.started.push(id)
      this.running.set(id, socket)
      this.tell(id, { type: 'session:created', sessionId: this.session(id), engine: frame.engine })
    }))
  }
  static async start(port = 0, lazy = true): Promise<Server> {
    const wss = new WebSocketServer({ port, host: '127.0.0.1' })
    await new Promise(resolve => wss.once('listening', resolve))
    return new Server(wss, lazy)
  }
  get port(): number { return (this.wss.address() as AddressInfo).port }
  session(id: string): string { return `${id}@${this.generation}` }
  tell(id: string, frame: object): void { this.running.get(id)!.send(JSON.stringify(frame)) }
  async stop(): Promise<void> {
    for (const socket of this.wss.clients) socket.terminate()
    await new Promise(resolve => this.wss.close(resolve))
  }
}

let tabs: TabManager, server: Server
afterEach(async () => { tabs.closeAllTabs(); await server.stop() })

const names = (count: number) => Array.from({ length: count }, (_, i) => `chat-${i}`)
/** Its session is confirmed (a view sees `connected` with a session). */
const up = (tab: { status: string; sessionId?: string }) => tab.status === 'connected' && !!tab.sessionId
const info = (id: string) => tabs.listTabs().find(tab => tab.conversationId === id)!
/** `count` connected chats; the last one opened is on screen. */
async function open(count: number, send = vi.fn(), engines: string[] = []): Promise<void> {
  server = await Server.start()
  tabs = new TabManager({ isDestroyed: () => false, webContents: { send } } as never)
  for (const [i, conversationId] of names(count).entries())
    tabs.resumeSession({ serverUrl: `http://127.0.0.1:${server.port}`, token: 'synthetic', cwd: '/synthetic', conversationId, engine: engines[i] } as ConnectionConfig & { conversationId: string })
  await expect.poll(() => tabs.listTabs().every(up), { timeout: 10_000 }).toBe(true)
}
async function restart(lazy = true): Promise<void> {
  const { port } = server
  await server.stop()
  await expect.poll(() => tabs.listTabs().some(up)).toBe(false)
  server = await Server.start(port, lazy)
}
/** Every tab is connected or put to sleep. */
const settled = () => expect.poll(() => tabs.listTabs().every(tab => tab.dormant || up(tab)), { timeout: 15_000 }).toBe(true)

it('starts only the chat on screen after a restart, and another one when the user writes in it', async () => {
  await open(10)
  await restart()
  await settled()
  expect(server.started).toEqual(['chat-9'])
  expect(tabs.listTabs().filter(tab => tab.dormant).map(tab => tab.conversationId)).toEqual(names(9))
  expect(info('chat-3')).toMatchObject({ dormant: true, status: 'disconnected' })

  tabs.acts.submitText(info('chat-3').id, 'go on', 'message-1')
  await expect.poll(() => up(info('chat-3')), { timeout: 5_000 }).toBe(true)
  expect(info('chat-3').dormant).toBeUndefined()
  expect(server.started).toEqual(['chat-9', 'chat-3'])
}, 30_000)

it('retires interrupted activity on all three engines when a replacement sends no idle frame', async () => {
  const send = vi.fn()
  await open(3, send, ['claude', 'codex', 'antigravity'])
  const ids = names(3)
  const latest = (id: string) => send.mock.calls.filter(([channel, tab]) =>
    channel === 'session:activity' && tab === info(id).id).at(-1)?.[2]
  for (const id of ids) server.tell(id, {
    type: 'session:activity', sessionId: server.session(id), hookDriven: true,
    isWorking: true, promptReady: false, waiting: true, rawTitle: 'Working',
  })
  await expect.poll(() => ids.every(id => latest(id)?.isWorking)).toBe(true)
  await restart()
  await settled()
  expect(server.started.sort()).toEqual(ids)
  for (const id of ids) expect(latest(id)).toMatchObject({
    hookDriven: true, isWorking: false, promptReady: true, waiting: false, rawTitle: '',
  })
}, 30_000)

it('keeps a running turn on a live reattachment until the engine reports its state', async () => {
  const send = vi.fn()
  await open(1, send)
  const id = 'chat-0'
  const activity = () => send.mock.calls.filter(([channel]) => channel === 'session:activity')
  server.tell(id, { type: 'session:activity', sessionId: server.session(id), hookDriven: true, isWorking: true })
  server.tell(id, { type: 'session:created', sessionId: 'live', reattached: true })
  server.tell(id, { type: 'session:activity', sessionId: 'live', hookDriven: true, isWorking: true })
  await expect.poll(() => activity().length).toBeGreaterThanOrEqual(2)
  expect(activity().map(([, , state]) => state.isWorking)).toEqual([true, true])
}, 30_000)

it('brings back at once a background chat that was in a turn or has a message waiting', async () => {
  await open(4)
  server.tell('chat-0', { type: 'session:activity', sessionId: server.session('chat-0'), isWorking: true, rawTitle: '' })
  await expect.poll(() => (tabs.getConnection(info('chat-0').id) as any).session.turn.open).toBe(true)
  const { port } = server
  await server.stop()
  await expect.poll(() => up(info('chat-1'))).toBe(false)
  tabs.acts.submitText(info('chat-1').id, 'written while the server was away', 'message-1')
  server = await Server.start(port)
  await settled()
  expect([...server.started].sort()).toEqual(['chat-0', 'chat-1', 'chat-3'])
  expect(info('chat-2').dormant).toBe(true)
}, 30_000)

it('reconnects as before to a server that does not know the request', async () => {
  await open(3)
  await restart(false)
  await settled()
  expect([...server.started].sort()).toEqual(names(3))
  expect(tabs.listTabs().some(tab => tab.dormant)).toBe(false)
}, 30_000)

it('starts the chat after all when the user came to it while the server was answering', async () => {
  await open(2)
  await restart()
  const tab = tabs.getTab(info('chat-0').id)!
  const internal = (tab.connection as any).session
  const dispatch = internal.dispatchMessage.bind(internal)
  internal.dispatchMessage = (frame: any) => {
    if (frame.type === 'session:not-running') tabs.switchTab(tab.id)
    dispatch(frame)
  }
  await expect.poll(() => server.started, { timeout: 15_000 }).toContain('chat-0')
  await settled()
  expect(info('chat-0').dormant).toBeUndefined()
}, 30_000)

/** The user opens the chat in the sidebar (sessions-bridge.ts). */
const show = (id: string) => { const tab = info(id).id; tabs.attachDormant(tab, true); tabs.switchTab(tab) }

it('asks for no engine when sleeping chats are opened one after another', async () => {
  await open(8)
  await restart()
  await settled()
  for (const id of names(7)) {
    show(id)
    await expect.poll(() => up(info(id)), { timeout: 5_000 }).toBe(true)
  }
  expect(server.started).toEqual(['chat-7'])
  expect(server.asleep).toEqual(names(7))

  tabs.acts.submitText(info('chat-3').id, 'go on', 'message-1')
  await expect.poll(() => server.sent, { timeout: 5_000 }).toEqual([['chat-3', 'go on']])
}, 30_000)

it('starts a chat opened on a server that does not know startAsleep, as before', async () => {
  await open(3)
  await restart()
  await settled()
  const { port } = server
  await server.stop()
  server = await Server.start(port, false)
  show('chat-0')
  await expect.poll(() => up(info('chat-0')), { timeout: 5_000 }).toBe(true)
  expect(server.started).toContain('chat-0')
  expect((info('chat-0') as { error?: string }).error).toBeUndefined()
}, 30_000)

it('starts the engine at once when the user acts before the opened chat is connected', async () => {
  await open(4)
  await restart()
  await settled()
  show('chat-0')
  tabs.acts.submitText(info('chat-0').id, 'written at once', 'message-1')
  show('chat-1')
  tabs.acts.warmSession(info('chat-1').id)
  await expect.poll(() => [...server.started].sort(), { timeout: 5_000 }).toEqual(['chat-0', 'chat-1', 'chat-3'])
  await expect.poll(() => server.sent, { timeout: 5_000 }).toEqual([['chat-0', 'written at once']])
  expect(server.asleep).toEqual([])
}, 30_000)

it('asks for no engine when stored chats without a tab are opened, and starts one the user reconnects', async () => {
  await open(1)
  const stored = (conversationId: string) => ({ serverUrl: `http://127.0.0.1:${server.port}`, token: 'synthetic', cwd: '/synthetic', conversationId }) as ConnectionConfig & { conversationId: string }
  for (const id of ['stored-1', 'stored-2']) tabs.resumeSession(stored(id), { toRead: true })
  // A tab kept from before: connected by the first switch to it.
  tabs.switchTab(tabs.resumeSession(stored('stored-3'), { background: true, toRead: true }))
  await expect.poll(() => tabs.listTabs().every(up), { timeout: 10_000 }).toBe(true)
  expect(server.started).toEqual(['chat-0'])
  expect([...server.asleep].sort()).toEqual(['stored-1', 'stored-2', 'stored-3'])

  tabs.reconnectTab(info('stored-2').id)
  await expect.poll(() => server.started, { timeout: 10_000 }).toEqual(['chat-0', 'stored-2'])
}, 30_000)
