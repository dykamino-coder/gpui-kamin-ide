import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emit: () => {}, on: () => {} }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))

import { pageHostOf, settle } from './bridge-host.test-support'
import { catchUp } from './catch-up'

// A two-word turn sent the KaminIDE chat page 25 console frames it never draws
// and the same capability and hook state again and again (live 11.12).

function host(tabs?: object) {
  const f = pageHostOf({ tabs })
  // A refused frame starts no catch-up here.
  f.host.setResyncHandler(() => {})
  return { bridge: f.host, attach: f.attach }
}
const of = (page: ReturnType<ReturnType<typeof host>['attach']>, channel: string) =>
  page.seen.filter((frame) => frame.channel === channel).map((frame) => frame.args)

const cap = { type: 'session:submission', sessionId: 's1', id: '', capable: true, retryable: false }
const idle = { rawTitle: '', isWorking: false, hookDriven: true, promptReady: true, waiting: false }

it('gives the standalone console only its requested local tail, without catch-up or live transcript delivery', async () => {
  const tail = [{ type: 'user', uuid: 'earlier', message: { content: 'previous question' } }]
  const replayJsonlToRenderer = vi.fn()
  const tab = { replayJsonlToRenderer, getChatEntries: vi.fn(() => tail) }
  const f = host({ getConnection: () => tab })
  const consoleView = f.attach('tools', { console: true }), plan = f.attach('tools')
  const parts = { transcript: { tabId: 'tab', source: 'replay' as const } }
  catchUp(f.bridge, [consoleView.view] as never, parts)
  expect(replayJsonlToRenderer).not.toHaveBeenCalled()
  catchUp(f.bridge, [consoleView.view, plan.view] as never, parts)
  expect(replayJsonlToRenderer).toHaveBeenCalledTimes(1)
  const emit = vi.spyOn(ipc, 'emit')
  try {
    expect(tab.getChatEntries).not.toHaveBeenCalled()
    await consoleView.say({ kind: 'send', channel: 'jsonl:request-replay', args: ['tab'] })
    expect(tab.getChatEntries.mock.calls).toEqual([[80]])
    expect(emit).not.toHaveBeenCalled()
  } finally { emit.mockRestore() }
  f.bridge.broadcast('jsonl-status', 'tab', { status: 'watching', replayComplete: true })
  f.bridge.broadcast('jsonl-entries', 'tab', [{ type: 'user', uuid: 'u', message: { content: 'text' } }])
  f.bridge.broadcast('pty-output', 'tab', 'terminal')
  await settle()
  expect(of(consoleView, 'jsonl-status')).toEqual([])
  expect(of(consoleView, 'jsonl-entries')).toEqual([['tab', tail]])
  expect(of(consoleView, 'pty-output')).toEqual([['tab', 'terminal']])
  expect(of(plan, 'jsonl-status')).toHaveLength(1)
})

it('a page shown again gets the newest draft of each chat before anything is typed in it, once', async () => {
  const f = host()
  const chat = f.attach('chat')
  const show = async (on: boolean) => { f.bridge.setWebviewVisible(chat.view as never, on); await settle() }
  const draft = (tab: string, revision: number, text: string) =>
    f.bridge.broadcast('workspace:draft:state', tab, { revision, manifest: 'm', value: { text, attachments: [{ name: 'big' }] } })
  await show(true)
  await show(false)
  draft('a', 1, 'usual')
  draft('a', 2, 'usual first')
  draft('b', 5, 'other')
  draft('gone', 1, 'closed since')
  f.bridge.broadcast('tab:closed', 'gone')
  f.bridge.broadcast('config-ready', false)
  f.bridge.broadcast('config-ready', true)
  await settle()
  expect(of(chat, 'workspace:draft:state')).toEqual([])
  await show(true)
  expect(of(chat, 'config-ready'), 'another page has set the token up').toEqual([[true]])
  const missed = [['a', { revision: 2, manifest: 'm', value: { text: 'usual first' } }], ['b', { revision: 5, manifest: 'm', value: { text: 'other' } }]]
  expect(of(chat, 'workspace:draft:state')).toEqual(missed)
  await show(false)
  await show(true)
  expect(of(chat, 'workspace:draft:state')).toEqual(missed)
})

it('a chat with hooks sends its console output whole and in order to the Console panel and the browser page only', async () => {
  const f = host()
  const chat = f.attach('chat'), consoleView = f.attach('tools', { console: true })
  const plan = f.attach('tools'), shell = f.attach('chat', { shell: true })
  // Before its hooks report, every page may still guess the prompt from it.
  f.bridge.broadcast('pty-output', 'tab', 'a', 1)
  f.bridge.broadcast('session:activity', 'tab', idle)
  for (const [data, mark] of [['b', 2], ['c', undefined], ['d', 3]] as const) {
    if (mark === undefined) f.bridge.broadcast('pty-output', 'tab', data)
    else f.bridge.broadcast('pty-output', 'tab', data, mark)
  }
  f.bridge.broadcast('pty-output', 'other', 'x', 4)
  await settle()
  const all = [['tab', 'a', 1], ['tab', 'b', 2], ['tab', 'c'], ['tab', 'd', 3], ['other', 'x', 4]]
  expect(of(consoleView, 'pty-output')).toEqual(all)
  expect(of(shell, 'pty-output')).toEqual(all)
  expect(of(chat, 'pty-output')).toEqual([['tab', 'a', 1], ['other', 'x', 4]])
  expect(of(plan, 'pty-output')).toEqual([['tab', 'a', 1], ['other', 'x', 4]])
  // A new CLI starts without hooks again.
  f.bridge.broadcast('pty-exit', 'tab', 0)
  f.bridge.broadcast('pty-output', 'tab', 'e', 5)
  await settle()
  expect(of(chat, 'pty-output').at(-1)).toEqual(['tab', 'e', 5])
})

it('a view gets a restated state once; a message from its page, a refusal or a shown/hidden change sends it again', async () => {
  const f = host()
  const chat = f.attach('chat')
  const restate = () => { f.bridge.broadcast('session:submission', 'tab', cap); f.bridge.broadcast('session:activity', 'tab', idle) }
  restate(); restate()
  await settle()
  expect([of(chat, 'session:submission').length, of(chat, 'session:activity').length]).toEqual([1, 1])
  chat.say({ kind: 'send', channel: 'diag:noop', args: [] })
  await settle()
  restate()
  await settle()
  expect([of(chat, 'session:submission').length, of(chat, 'session:activity').length]).toEqual([2, 2])
  chat.view.postMessage.mockImplementationOnce(async () => false)
  f.bridge.broadcast('session:activity', 'tab', { ...idle, promptReady: false })
  await settle()
  f.bridge.broadcast('session:activity', 'tab', { ...idle, promptReady: false })
  f.bridge.setWebviewVisible(chat.view as never, false)
  f.bridge.broadcast('session:activity', 'tab', { ...idle, promptReady: false })
  await settle()
  // The page took what it had refused.
  expect(of(chat, 'session:activity').map((a) => (a[1] as typeof idle).promptReady)).toEqual([true, true, false])
  expect(chat.view.postMessage.mock.calls.filter(([frame]) => frame.channel === 'session:activity')).toHaveLength(4)
})
