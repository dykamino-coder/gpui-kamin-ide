// The console page and the chat it shows start apart: KaminIDE creates the page
// after its chats have attached, a page can reload alone, and a hidden panel is
// sent nothing. The server sends a chat's console once per connection, so a page
// that was not there drew an empty console for as long as the CLI stayed quiet
// (ChatGPT, live 24.12: 8 of 8 restarts). A page now asks for the console it lacks.
import { afterEach, expect, it, vi } from 'vitest'

const ipc = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => void>()
  return {
    on: (channel: string, fn: (...args: any[]) => void) => { handlers.set(channel, fn) },
    emit: (channel: string, ...args: any[]) => { handlers.get(channel)?.(...args) },
  }
})
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))
vi.mock('./main/tab-manager', () => ({}))
vi.mock('./main/config/store', () => ({}))
vi.mock('./main/ipc/sessions', () => ({}))
vi.mock('./main/ipc/config', () => ({}))
vi.mock('./main/ipc/tabs', () => ({}))
vi.mock('./main/ipc/skills-agents', () => ({}))
vi.mock('./main/ipc/hooks', () => ({}))
vi.mock('./main/ipc/logs', () => ({}))
vi.mock('./main/ipc/mcp', () => ({}))
vi.mock('./main/ipc/plugins', () => ({}))
vi.mock('./main/ipc/marketplaces', () => ({}))
vi.mock('./main/ipc/monitors', () => ({}))
vi.mock('./main/plugin-monitors', () => ({}))
vi.mock('./main/plugin-lsp', () => ({}))
vi.mock('./main/sync/sync-client', () => ({}))
vi.mock('./main/error-log', () => ({}))
vi.mock('./main/notifications/toast-window', () => ({ closeOwnedNotices: vi.fn(), tabConditionOwner: () => 'owner' }))
vi.mock('./main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('./main/mcp/manager', () => ({}))
vi.mock('./main/mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('./main/hooks/emit-bridge-event', () => ({}))
vi.mock('./core-ipc', () => ({}))
vi.mock('./main/ipc/sync', () => ({}))
vi.mock('./incident-diagnostics', () => ({ recordConversationIdentity: vi.fn() }))

import { BridgeHost } from './bridge-host'
import { catchUp } from './catch-up'
import { DeferredReplies } from './deferred-replies'
import { FolderChanges } from './folder-change'
import { ResyncTracker } from './resync-tracker'
import { registerConsoleIpc } from './main/ipc/console'
import { ConnectionManager } from './main/ws/kaminide-tab'

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)) }
const chats: ConnectionManager[] = []
afterEach(() => { for (const chat of chats.splice(0)) chat.disconnect({ endSession: true }) })

/** A chat whose server keeps its console, and the host its pages attach to. */
function setup(protocol: object = { consoleReplay: 1 }) {
  const bridge = Object.assign(Object.create(BridgeHost.prototype), {
    webviews: new Set(), webviewRoles: new Map(), disposed: false, sink: {}, folderChanges: new FolderChanges(),
    invokeDiagnostics: { attach() {}, detach() {}, setHidden() {} },
    resync: new ResyncTracker(), deferredReplies: new DeferredReplies(),
  }) as BridgeHost
  const chat = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as never, {
    isDestroyed: () => false,
    webContents: { send: (channel: string, ...args: unknown[]) => bridge.broadcast(channel, ...args) },
  } as never, 'tab')
  chats.push(chat)
  Object.assign(bridge, { tabManager: {
    forgetTerminalView: (view: unknown) => chat.terminalDrawn(view, null),
    getConnection: (id: string) => id === 'tab' ? chat : undefined,
    tabListSnapshot: () => ({ tabs: [{ id: 'tab' }], revision: 1 }),
    activeSwitch: () => ({ tabId: 'tab', seq: 1, generation: 'g' }),
  } })
  registerConsoleIpc(() => bridge.getTabManager())

  const internal = chat as any
  let ring = '', count = 0
  const requests: string[] = []
  const server = {
    /** The answer waits here until the test lets it go. */
    answers: [] as Array<() => void>,
    print(data: string) {
      ring += data
      internal.dispatchMessage({ type: 'session:output', data, total: count += data.length })
    },
    requests,
  }
  const socket = {
    readyState: 1, bufferedAmount: 0, removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn(),
    send: (raw: string) => {
      const { type } = JSON.parse(raw)
      if (type !== 'session:console-request') return
      requests.push(type)
      const data = ring
      server.answers.push(() => internal.dispatchMessage({ type: 'session:output', data, screen: 'asked' }))
    },
  }
  internal.ws = socket
  internal.dispatchMessage({ type: 'session:created', sessionId: 'live', ...protocol })

  /** One document of the Console panel: it asks for the console as it mounts it. */
  const page = () => {
    let listener: ((msg: unknown) => void) | undefined
    const shown = { text: '', frames: 0, whole: false }
    const say = (channel: string, ...args: unknown[]) => listener?.({ kind: 'send', channel, args })
    const view = {
      onDidReceiveMessage: (fn: (msg: unknown) => void) => { listener = fn; return { dispose() {} } },
      postMessage: async (frame: { channel?: string; args: any[] }) => {
        if (frame.channel === 'pty-missed') { say('pty-attach', 'tab'); return true }
        if (frame.channel !== 'pty-output') return true
        const [, data, , screen] = frame.args
        shown.frames++
        shown.text = screen ? data : shown.text + data
        shown.whole ||= !!screen
        return true
      },
    }
    bridge.attach(view as never, 'tools', { console: true, untilReady: true })
    return { shown, view, mount: () => say('pty-attach', 'tab') }
  }
  return { bridge, chat, server, page }
}

it('a page created after the chat attached gets the console as it stands', async () => {
  const { server, page } = setup()
  const console = page()
  // The page is still loading: KaminIDE takes no post for it, and nothing sends this again.
  server.print('Codex session\r\nready\r\n')
  await settle()
  expect(console.shown.frames).toBe(0)
  console.mount()
  server.answers.shift()!()
  await settle()
  expect(console.shown.text).toBe('Codex session\r\nready\r\n')
})

it('output around the answer is drawn once: what came before it is in it, what comes after follows', async () => {
  const { server, page } = setup()
  server.print('one ')
  const console = page()
  console.mount()
  const answer = server.answers.shift()!
  answer()
  server.print('two ')
  await settle()
  expect(console.shown.text).toBe('one two ')
})

it('live output that reached the page before the answer is replaced by it, not drawn twice', async () => {
  const { bridge, server, page } = setup()
  server.print('one ')
  const console = page()
  ;(bridge as any).onMessage({ kind: 'send', channel: 'pty-drawn', args: ['tab', 0] }, console.view)
  server.print('two ')
  console.mount()
  server.answers.shift()!()
  await settle()
  expect(console.shown.text).toBe('one two ')
})

it('only the pages that asked get the console again, once each', async () => {
  const { server, page } = setup()
  const first = page(), second = page(), third = page()
  first.mount()
  server.print('text')
  server.answers.shift()!()
  await settle()
  const before = first.shown.frames
  second.mount()
  third.mount()
  for (const answer of server.answers.splice(0)) answer()
  await settle()
  expect([second.shown, third.shown]).toEqual([1, 2].map(() => ({ text: 'text', frames: 1, whole: true })))
  expect(first.shown.frames).toBe(before)
})

it('a request a sleeping chat left unanswered does not hold up the next page', async () => {
  const { server, page } = setup()
  page().mount()
  server.answers.length = 0
  server.print('awake')
  const next = page()
  next.mount()
  server.answers.shift()!()
  await settle()
  expect(next.shown.text).toBe('awake')
})

it('a panel hidden while its chat printed asks for that console when it is shown', async () => {
  const { bridge, server, page } = setup()
  const console = page()
  console.mount()
  server.print('before ')
  server.answers.shift()!()
  await settle()
  bridge.setResyncHandler(views => bridge.runResync(views, send => catchUp(bridge, views, {}, send)))
  bridge.setWebviewVisible(console.view as never, false)
  server.print('hidden ')
  await settle()
  bridge.setWebviewVisible(console.view as never, true)
  await settle()
  expect(server.requests).toHaveLength(2)
  server.answers.shift()!()
  server.print('after')
  await settle()
  expect(console.shown.text).toBe('before hidden after')
})

it('a panel shown again that missed nothing asks for nothing', async () => {
  const { bridge, server, page } = setup()
  const console = page()
  console.mount()
  server.answers.shift()!()
  await settle()
  bridge.setResyncHandler(views => bridge.runResync(views, send => catchUp(bridge, views, {}, send)))
  bridge.setWebviewVisible(console.view as never, false)
  bridge.setWebviewVisible(console.view as never, true)
  await settle()
  expect(server.requests).toHaveLength(1)
})

it('the console a new connection brings goes to every page', async () => {
  const { chat, server, page } = setup()
  const first = page(), second = page()
  first.mount()
  second.mount()
  server.answers.shift()!()
  server.print('old')
  await settle()
  ;(chat as any).dispatchMessage({ type: 'session:output', data: 'old and new', screen: 'reconnect' })
  await settle()
  expect([first.shown.text, second.shown.text]).toEqual(['old and new', 'old and new'])
})

it('a server without the console request is asked for nothing', () => {
  const { server, page } = setup({})
  page().mount()
  expect(server.requests).toEqual([])
})