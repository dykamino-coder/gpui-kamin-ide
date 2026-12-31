import { expect, it, vi } from 'vitest'
import { TabConsole } from '@kamin/bridge-client/host/tab-console'
import { FIRST_PAUSE_MS, MAX_FAILURES } from './view-resyncs'
import { catchUp } from './catch-up'
import { pageHostOf, settle } from './bridge-host.test-support'

const emit = vi.hoisted(() => vi.fn())
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: {
    emit,
    hasHandler: (channel: string) => channel === 'view:start',
    invokeHandler: async () => ({ config: {}, tabs: [{ id: 'tab' }], activeTabId: 'tab', persisted: [] }),
  },
}))

function setup() {
  const visibility: Array<[string, boolean]> = []
  const terminal = new TabConsole({
    tabId: () => 'tab',
    toViews: () => {},
    send: frame => {
      if (frame.type === 'session:console-visible') visibility.push([frame.sessionId, frame.visible])
    },
  })
  terminal.opened()
  terminal.started({ type: 'session:created', sessionId: 'live', consoleVisibility: 1 })
  emit.mockImplementation((channel, { view }, id, visible) => {
    if (channel === 'pty-visible' && id === 'tab') terminal.show(view, visible)
  })
  const { host: bridge, attach } = pageHostOf({ tabs: {
    acts: { forgetTerminalView(view: unknown, gone: boolean) { if (gone) terminal.show(view, false) } },
    tabListSnapshot: () => ({ tabs: [{ id: 'tab' }], revision: 1 }),
  } })
  return { bridge, attach, visibility, restart: () => terminal.started({ type: 'session:restarted', sessionId: 'next' }) }
}

it('a slow page holds its vote only until the last refused catch-up', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const { bridge, visibility, restart, attach } = setup()
    const page = attach('tools', { console: true }, async () => false)
    const visible = { kind: 'send', channel: 'pty-visible', args: ['tab', true] }
    const stalled = vi.fn()
    bridge.setResyncStalledHandler(stalled)
    bridge.setResyncHandler(views => bridge.runResync(views, send => catchUp(bridge, views, { list: true }, send)))
    await page.say(visible)
    bridge.broadcast('pty-output', 'tab', 'one line')
    await settle(40)
    expect(visibility).toEqual([['live', true]])
    for (let i = 0; i < MAX_FAILURES; i++) {
      vi.advanceTimersByTime(FIRST_PAUSE_MS * 2 ** i)
      await settle(40)
    }
    expect(stalled).toHaveBeenCalledOnce()
    await page.say(visible)
    restart()
    expect(visibility).toEqual([['live', true], ['live', false]])
  } finally {
    vi.useRealTimers()
  }
})

it.each(['reveal', 'start'])('asks again after a late %s and trusts only the new answer', async edge => {
  const { bridge, visibility, restart, attach } = setup()
  const p = attach('tools', { console: true })
  const visible = { kind: 'send', channel: 'pty-visible', args: ['tab', true] }
  if (edge === 'reveal') bridge.setWebviewVisible(p.view as never, false)
  await p.say(visible)
  if (edge === 'reveal') bridge.setWebviewVisible(p.view as never, true)
  else await p.say({ kind: 'invoke', channel: 'view:start', id: 1, generation: 'doc', args: [] })
  await settle(40)
  expect(p.seen.filter(frame => frame.channel === 'bridge:console-check')).toHaveLength(1)
  expect(visibility.at(-1)?.[1]).not.toBe(true)
  await p.say(visible)
  restart()
  expect(visibility.slice(-2)).toEqual([['live', true], ['next', true]])
})
