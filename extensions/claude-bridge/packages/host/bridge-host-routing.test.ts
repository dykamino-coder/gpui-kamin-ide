import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emit: (..._args: unknown[]) => {} }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))

import { filingHostOf, pageHostOf, settle, submissionsFor } from './bridge-host.test-support'

it('only the panel drawing its own terminal gets live output after hooks take over', async () => {
  const emit = vi.spyOn(ipc, 'emit')
  const f = pageHostOf()
  let bound = 'tab'
  const a = f.attach('chat', { one: { chat: () => bound } })
  const b = f.attach('chat', { one: { chat: () => 'other' } })
  const send = (channel: string, ...args: unknown[]) => a.say({ kind: 'send', channel, args })
  f.host.broadcast('session:activity', 'tab', { hookDriven: true })
  const print = () => f.host.broadcast('pty-output', 'tab', 'data')
  print()
  await send('pty-attach', 'tab')
  print()
  await settle()
  const output = (page: typeof a) => page.seen.filter(frame => frame.channel === 'pty-output')
  expect(output(a)).toHaveLength(1)
  expect(output(b)).toHaveLength(0)
  await send('pty-drawn', 'tab', null)
  print()
  await settle()
  expect(output(a)).toHaveLength(1)
  bound = 'other'
  emit.mockClear()
  for (const channel of ['pty-input', 'pty-resize', 'pty-attach', 'pty-drawn']) await send(channel, 'tab', 5)
  expect(emit).not.toHaveBeenCalled()
  await send('pty-input', 'other', 'x')
  expect(emit).toHaveBeenCalledOnce()
})

/** A chat, a tools and a customize page. */
function fanOut() {
  const f = pageHostOf()
  const pages = { chat: f.attach('chat'), tools: f.attach('tools'), customize: f.attach('customize') }
  return { ...f, pages, got: (role: keyof typeof pages) => pages[role].seen.map(frame => frame.channel) }
}
/** One page on screen that refuses every post, and the catch-ups asked for it. */
function refusingPage(role: 'chat' | 'tools' = 'chat') {
  const f = pageHostOf()
  const { view } = f.attach(role, undefined, async () => false)
  f.host.setWebviewVisible(view as never, true)
  const resync = vi.fn()
  f.host.setResyncHandler(resync)
  return { ...f, view, resync }
}

it('names the view a console report came from and ignores one from a view that is sent no output', async () => {
  const emit = vi.spyOn(ipc, 'emit')
  const f = pageHostOf()
  const { view, say } = f.attach('tools')
  await say({ kind: 'send', channel: 'pty-drawn', args: ['tab', 3] })
  expect(emit).toHaveBeenLastCalledWith('pty-drawn',
    { sender: expect.any(Object), view, to: expect.any(Function), replay: expect.any(Function) }, 'tab', 3)
  emit.mockClear()
  f.host.setWebviewVisible(view as never, false)
  await say({ kind: 'send', channel: 'pty-drawn', args: ['tab', 4] })
  expect(emit, 'a late report from a hidden view').not.toHaveBeenCalled()
  await say({ kind: 'send', channel: 'pty-drawn', args: ['tab', null] })
  expect(emit, 'withdrawing always goes through').toHaveBeenCalledOnce()
})

it('stops counting a view for console flow when it is hidden or refuses delivery', async () => {
  const f = refusingPage('tools')
  const forget = f.tabs.acts.forgetTerminalView
  f.host.setWebviewVisible(f.view as never, false)
  expect(forget).toHaveBeenCalledWith(f.view, true)
  f.host.setWebviewVisible(f.view as never, true)
  forget.mockClear()
  f.host.broadcast('pty-output', 'tab', 'data', 1)
  await settle()
  expect(forget).toHaveBeenCalledWith(f.view, false)
})

it('sends the commands snapshot only to chat views and the diagnostic logs only to customize', async () => {
  const f = fanOut()
  for (const channel of ['commands:snapshot', 'commands:output', 'mcp:test-log', 'mcp:test-log-cleared', 'logs:entry', 'mcp-servers-changed'])
    f.host.broadcast(channel, 'tab', {})
  await settle()
  expect(f.got('chat')).toEqual(['commands:snapshot', 'commands:output', 'mcp-servers-changed'])
  expect(f.got('tools')).toEqual(['mcp-servers-changed'])
  expect(f.got('customize')).toEqual(['mcp:test-log', 'mcp:test-log-cleared', 'logs:entry', 'mcp-servers-changed'])
})

it('coalesces refused state delivery into one resync and never replays a one-shot', async () => {
  const f = refusingPage()
  f.host.broadcast('toast:show', 'once')
  await settle()
  expect(f.resync).not.toHaveBeenCalled()
  f.host.broadcast('tab:switched', 'a')
  f.host.broadcast('tab:switched', 'b')
  await settle()
  expect(f.resync).toHaveBeenCalledTimes(1)
  f.host.broadcast('tab:switched', 'still refused')
  await settle()
  expect(f.resync).toHaveBeenCalledTimes(1)
  expect(f.view.postMessage).toHaveBeenCalledTimes(4)
})

// Live 1.0.165 restart: the chat view refused the tab lists sent while it was
// starting, kept a one-tab list, and showed a restored chat as "Disconnected"
// forever. The tab list is state: a view that missed it, refused or hidden, is
// caught up (the catch-up sends the current list first).
it('a refused or hidden tab list makes the view stale and is caught up', async () => {
  const refused = refusingPage()
  refused.host.broadcast('tab:list-changed', [{ id: 'restored' }])
  await settle()
  expect(refused.resync).toHaveBeenCalledTimes(1)
  const hidden = refusingPage()
  hidden.host.setWebviewVisible(hidden.view as never, false)
  hidden.host.broadcast('tab:list-changed', [{ id: 'restored' }, { id: 'warm' }])
  expect(hidden.resync).not.toHaveBeenCalled()
  hidden.host.setWebviewVisible(hidden.view as never, true)
  expect(hidden.resync).toHaveBeenCalledExactlyOnceWith([hidden.view], true)
})

it('does not feed delivery failures back into the captured console transport', async () => {
  const f = refusingPage()
  const captured = vi.spyOn(console, 'warn').mockImplementation(() => {
    if (f.view.postMessage.mock.calls.length < 8) f.host.broadcast('logs:entry', 'delivery warning')
  })
  try {
    f.host.broadcast('toast:show', 'one-shot')
    await settle()
    expect(captured).not.toHaveBeenCalled()
    expect(f.view.postMessage).toHaveBeenCalledTimes(1)
  } finally { captured.mockRestore() }
})

it('a catch-up reaches only the views it is for, in order, and only what their role renders', async () => {
  const f = fanOut()
  const send = f.host.catchUpSink([f.pages.chat.view, f.pages.tools.view] as never)
  send('tab:switched', 'a', 3, 'g')
  send('jsonl-entries', 'a', [1])
  send('streaming-entry', 'a', {})
  await settle()
  expect(f.got('chat')).toEqual(['tab:switched', 'jsonl-entries', 'streaming-entry'])
  expect(f.got('tools')).toEqual(['tab:switched', 'jsonl-entries'])
  expect(f.got('customize')).toEqual([])
})
it('a live event sent during a catch-up reaches the view after the catch-up, as in the browser host', async () => {
  const seen: string[] = []
  let release: () => void = () => {}
  // The first delivery stalls (a slow view): the catch-up is still on its way.
  let first = true
  const { host, attach } = pageHostOf()
  const { view } = attach('chat', undefined, (frame: { channel: string }) => {
    seen.push(frame.channel)
    if (!first) return Promise.resolve(true)
    first = false
    return new Promise<boolean>(resolve => { release = () => resolve(true) })
  })
  const send = host.catchUpSink([view] as never)
  for (let i = 0; i < 12; i++) send('jsonl-entries', 'a', [i])
  host.broadcast('session:activity', 'a', 'busy')
  release()
  await settle(20)
  expect(seen).toEqual([...Array(12).fill('jsonl-entries'), 'session:activity'])
})
it('files a message before it goes on: the same one sent again reaches no handler, and a reloaded view gets its receipt', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-submissions-'))
  try {
    const { host, attach, file } = pageHostOf({ tabs: { getConnection: (id: string) => (id === 'tab-1' ? {} : undefined) } })
    const { say } = attach()
    const emit = vi.spyOn(ipc, 'emit')
    file({ submissions: await submissionsFor((channel, ...args) => host.broadcast(channel, ...args), dir) })
    const message = { kind: 'send', channel: 'pty-submit-text', args: ['tab-1', 'run the tests', 'm1'] }
    await say(message)
    await say(message)
    expect(emit.mock.calls.filter(([channel]) => channel === 'pty-submit-text')).toHaveLength(1)
    const receipt = host.catchUpFrames().find((frame) => frame.channel === 'session:submission')
    expect(receipt?.args).toEqual(['tab-1', expect.objectContaining({ id: 'm1', state: 'queued', snapshot: true })])
    emit.mockRestore()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
it('gives a message for a chat this host does not have back to the input instead of dropping it', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-submissions-'))
  const emit = vi.spyOn(ipc, 'emit')
  try {
    const { page, published } = await filingHostOf(dir)
    const draft = { text: 'typed while the chat was away' }
    await page.say({ kind: 'send', channel: 'pty-submit-text', args: ['tab-gone', 'typed while the chat was away', 'm9', draft] })
    expect(emit.mock.calls.filter(([channel]) => channel === 'pty-submit-text')).toHaveLength(0)
    expect(published).toContainEqual({ channel: 'session:submission', args: ['tab-gone', expect.objectContaining({
      id: 'm9', text: 'typed while the chat was away', rejected: true, restore: draft })] })
  } finally {
    emit.mockRestore()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
