import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'
import { frameOfChat } from '../../one-chat'

// `bridge:reconnected` makes every page subscribe again and pull the tab list
// and the shown chat's history. After a server restart each open chat
// reconnects; only the one on screen has something a page must pull.

const managers: ConnectionManager[] = []
afterEach(() => { managers.splice(0).forEach(m => m.dispose()); vi.useRealTimers() })

/** `count` chats in one window; the last one is on screen. */
function open(count: number) {
  vi.useFakeTimers()
  const send = vi.fn()
  for (let i = 0; i < count; i++) {
    const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as never,
      { webContents: { send } } as never, `tab-${i}`)
    manager.setRendererMuted(i !== count - 1)
    managers.push(manager)
  }
  /** Every chat's socket opens: the first time, or again after a restart. */
  const connect = () => {
    for (const manager of managers) {
      const socket = { readyState: 1, send: vi.fn(), removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn() }
      ;(manager as any).session.link.adopt(socket)
      ;(manager as any).session.socketOpened(socket)
    }
  }
  const refreshes = () => send.mock.calls.filter(call => call[0] === 'bridge:reconnected').length
  return { connect, refreshes, send }
}

it('each visible Zen page refreshes once for its own socket and still hears a workspace restart', () => {
  const { connect, send } = open(10)
  for (const m of managers) m.setRendererMuted(false)
  connect()
  vi.advanceTimersByTime(120_000)
  send.mockClear()
  connect()
  const refreshes = send.mock.calls.filter(([channel]) => channel === 'bridge:reconnected')
  expect(refreshes).toHaveLength(10)
  for (let i = 0; i < 10; i++) {
    const chat = () => 'tab-' + i
    const reaches = (args: unknown[]) => frameOfChat(
      { kind: 'event', channel: 'bridge:reconnected', args }, { chat }, id => id.startsWith('tab-'),
    )
    expect(refreshes.filter(([, ...args]) => reaches(args))).toEqual([['bridge:reconnected', chat()]])
    expect(reaches([])).toBeDefined()
  }
})

it('refreshes the pages once when ten chats reconnect after a restart', () => {
  const { connect, refreshes } = open(10)
  connect()
  expect(refreshes()).toBe(0)
  vi.advanceTimersByTime(120_000)
  connect()
  expect(refreshes()).toBe(1)
})

it('does not debounce the next visible reconnect against a skipped background refresh', () => {
  const { connect, refreshes } = open(2)
  connect()
  vi.advanceTimersByTime(120_000)
  connect()
  expect(refreshes()).toBe(1)
  managers[1]!.setRendererMuted(true)
  managers[0]!.setRendererMuted(false)
  vi.advanceTimersByTime(31_000)
  connect()
  expect(refreshes()).toBe(2)
  vi.advanceTimersByTime(31_000)
  connect()
  expect(refreshes()).toBe(2)
})

it('a chat that reconnected off screen brings what it missed when it is shown', () => {
  const { connect } = open(2)
  connect()
  const [background] = managers
  const replay = vi.spyOn((background as any).session.history, 'replayJsonlToRenderer').mockImplementation(() => {})
  background!.setRendererMuted(false)
  background!.setRendererMuted(true)
  ;(background as any).session.history.batcher.queueMain([{ type: 'user', uuid: 'missed', message: { role: 'user', content: 'missed' } }])
  vi.advanceTimersByTime(1_000)
  background!.setRendererMuted(false)
  expect(replay).toHaveBeenCalled()
})
