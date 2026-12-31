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

import { pageHostOf, settle } from './bridge-host.test-support'
import { catchUp } from './catch-up'
import { registerConsoleIpc } from './main/ipc/console'
import { ConnectionManager } from './main/ws/kaminide-tab'

const chats: ConnectionManager[] = []
afterEach(() => { for (const chat of chats.splice(0)) chat.disconnect({ endSession: true }) })

/** A chat whose server keeps its console, and the host its pages attach to. */
function setup(protocol: object = { consoleReplay: 1 }) {
  const { host: bridge, attach } = pageHostOf({ tabs: {
    acts: { forgetTerminalView: (view: unknown, hidden: boolean) => {
      if (hidden) chat.console.show(view, false)
      chat.terminalDrawn(view, null)
    } },
    getConnection: (id: string) => id === 'tab' ? chat : undefined,
    tabListSnapshot: () => ({ tabs: [{ id: 'tab' }], revision: 1 }),
  } })
  const chat = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as never, {
    isDestroyed: () => false,
    webContents: { send: (channel: string, ...args: unknown[]) => bridge.broadcast(channel, ...args) },
  } as never, 'tab')
  chats.push(chat)
  registerConsoleIpc(() => bridge.getTabManager())

  const internal = (chat as any).session
  let ring = '', count = 0
  const requests: string[] = []
  const server = {
    visibility: [] as Array<[string, boolean]>,
    restart: () => internal.dispatchMessage({ type: 'session:restarted', sessionId: 'next' }),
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
      const { type, sessionId, visible } = JSON.parse(raw)
      if (type === 'session:console-visible') server.visibility.push([sessionId, visible])
      if (type !== 'session:console-request') return
      requests.push(type)
      const data = ring
      server.answers.push(() => internal.dispatchMessage({ type: 'session:output', data, screen: 'asked' }))
    },
  }
  internal.link.adopt(socket)
  internal.dispatchMessage({ type: 'session:created', sessionId: 'live', ...protocol })

  /** One document of the Console panel: it asks for the console as it mounts it. */
  const page = () => {
    const shown = { text: '', frames: 0, whole: false }
    const { view, say } = attach('tools', { console: true, untilReady: true }, async (frame: { channel?: string; args: any[] }) => {
      if (frame.channel === 'pty-missed') { send('pty-attach', 'tab'); return true }
      if (frame.channel !== 'pty-output') return true
      const [, data, , screen] = frame.args
      shown.frames++
      shown.text = screen ? data : shown.text + data
      shown.whole ||= !!screen
      return true
    })
    const send = (channel: string, ...args: unknown[]) => { void say({ kind: 'send', channel, args }) }
    return { shown, view, send, mount: () => send('pty-attach', 'tab') }
  }
  return { bridge, chat, server, page, attach }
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
  const { server, page } = setup()
  server.print('one ')
  const console = page()
  console.send('pty-drawn', 'tab', 0)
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
  ;(chat as any).session.dispatchMessage({ type: 'session:output', data: 'old and new', screen: 'reconnect' })
  await settle()
  expect([first.shown.text, second.shown.text]).toEqual(['old and new', 'old and new'])
})

it('a server without the console request is asked for nothing', () => {
  const { server, page } = setup({})
  page().mount()
  expect(server.requests).toEqual([])
})
it('only the first and last viewer count, including across a process change and a page lost without cleanup', () => {
  const { bridge, server, page } = setup({ consoleVisibility: 1 })
  const first = page(), other = page()
  first.send('pty-visible', 'tab', true)
  other.send('pty-visible', 'tab', true)
  first.send('pty-visible', 'tab', false)
  expect(server.visibility).toEqual([['live', true]])
  server.restart()
  bridge.setWebviewVisible(other.view as never, false)
  other.send('pty-visible', 'tab', true)
  expect(server.visibility).toEqual([['live', true], ['next', true], ['next', false]])
})

it('does not send visibility to a server without the capability', () => {
  const { server, page } = setup()
  const first = page()
  first.send('pty-visible', 'tab', true)
  first.send('pty-visible', 'tab', false)
  expect(server.visibility).toEqual([])
})

it('a browser disconnect ends only its own look, even with a console cached in a different tab', async () => {
  const { attach, server } = setup({ consoleVisibility: 1 })
  const a = attach('chat', { shell: true }), b = attach('chat', { shell: true })
  const visible = { kind: 'send', channel: 'pty-visible', args: ['tab', true] }
  await a.say(visible)
  await b.say(visible)
  await a.say({ kind: 'send', channel: 'pty-drawn', args: ['tab', null] })
  b.dispose()
  expect(server.visibility).toEqual([['live', true]])
  a.dispose()
  expect(server.visibility).toEqual([['live', true], ['live', false]])
})

it('a Zen page can release its former console after rebinding but cannot claim it again', async () => {
  const { attach, server } = setup({ consoleVisibility: 1 })
  let id = 'tab'
  const zen = attach('chat', { one: { chat: () => id } })
  const report = (seen: boolean) => zen.say({ kind: 'send', channel: 'pty-visible', args: ['tab', seen] })
  await report(true)
  id = 'other'
  await report(false)
  await report(true)
  expect(server.visibility).toEqual([['live', true], ['live', false]])
})
