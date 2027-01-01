import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emit: (..._args: unknown[]) => {}, hasHandler: (_channel: string) => true,
  invokeHandler: async (..._args: unknown[]): Promise<unknown> => ({}) }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))

import { pageHostOf, settle, submissionsFor } from './bridge-host.test-support'
import { catchUp, resyncParts } from './catch-up'

it('reconstructs the approval and mode from the first durable write on a replacement tab', async () => {
  const { submitCard, restoreCard } = await import('./chat-questions')
  const beforePlan = { workspace: 'ask' }
  const connection = { getConversationId: () => 'chat', getPermissionSelection: () => ({ beforePlan }),
    finishPlanMode: vi.fn(), selectPermissionMode: vi.fn(() => true) }
  const tabs = { getConnection: () => connection } as never
  const records: import('./submission-state').SubmissionState[] = []
  const open = () => submissionsFor(() => {}, undefined, {
    storage: { load: () => records[0] ?? { submissions: [], consumedRows: [] },
      save: state => { records.push(structuredClone(state)) } },
    delivery: {
      target: () => ({ engine: 'original', cwd: '/work', conversation: 'chat', session: undefined }),
      send: vi.fn(() => true), wake: vi.fn(), restore: vi.fn(() => true), rescue: () => 'other', steer: vi.fn(),
    },
  })
  const first = await open()
  await submitCard(tabs, first, 'tab', 'approved', 'plan-old', vi.fn(), 'ask')
  const second = await open()
  second.restore(new Set(['tab']))
  expect(restoreCard(tabs, second, 'tab', 'plan-other')).toBe(false)
  expect(restoreCard(tabs, second, 'tab', 'plan-old')).toBe(true)
  expect(connection.selectPermissionMode).toHaveBeenCalledWith('ask')
  expect(second.snapshot({ receipts: 'tab' })).toHaveLength(1)
  await first.flush()
  await second.flush()
})

it('keeps a card addressed to the chat and engine at admission when the tab changes during the write', async () => {
  const { submitCard } = await import('./chat-questions')
  const tabs = { getConnection: () => ({ getConversationId: () => 'chat' }) } as never
  const initial = { engine: 'original', cwd: '/work', conversation: 'chat' }
  let target = initial
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const saved: import('./submission-state').SubmissionState[] = []
  const send = vi.fn(() => true)
  const wake = vi.fn()
  const ledger = await submissionsFor(() => {}, undefined, {
    storage: { load: () => ({ submissions: [], consumedRows: [] }), save: state => {
      saved.push(structuredClone(state))
      return gate
    } },
    delivery: { target: () => ({ ...target, session: undefined }), send, wake,
      restore: vi.fn(() => true), rescue: () => 'rescued', steer: vi.fn() },
  })
  const pending = submitCard(tabs, ledger, 'tab', 'blue', 'ask-old')
  target = { ...initial, engine: 'next', conversation: 'different' }
  release()
  expect(await pending).toBe(true)
  expect(saved[0]?.submissions[0]?.delivery).toMatchObject({ ...initial, card: { key: 'ask-old' } })
  expect(wake).not.toHaveBeenCalledWith('tab')
  expect(send).not.toHaveBeenCalled()
  await ledger.flush()
})

async function chatHost() {
  const { host, attach, file } = pageHostOf({
    tabs: { getConnection: (id: string) => (id === 'tab' ? { replayJsonlToRenderer() {} } : undefined) },
  })
  const { view, seen, say } = attach()
  file({ submissions: await submissionsFor((channel, ...args) => host.broadcast(channel, ...args)) })
  const questions = () => seen.filter(frame => frame.channel === 'ask-user-question' || frame.channel === 'permission-request')
    .map(frame => (frame.args[1] as { requestId: string }).requestId)
  const reload = async () => {
    seen.length = 0
    await say({ kind: 'send', channel: 'jsonl:request-replay', args: [] })
    await settle()
  }
  return { host, view: view as never, seen, say, questions, reload }
}

it('distinguishes a durable duplicate from an answer whose write has not finished', async () => {
  const { submitCard } = await import('./chat-questions')
  const tabs = { getConnection: () => ({ getConversationId: () => 'chat' }) } as never
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const accepted = vi.fn()
  const send = vi.fn(() => true)
  const save = vi.fn(() => gate)
  const ledger = await submissionsFor(() => {}, undefined, {
    storage: { load: () => ({ submissions: [], consumedRows: [] }), save },
    delivery: {
      target: () => ({ engine: 'original', cwd: '/work', conversation: 'chat', session: undefined }),
      send, wake: vi.fn(), restore: vi.fn(() => true), rescue: () => 'other', steer: vi.fn(),
    },
  })
  const submit = (text = 'blue') => submitCard(tabs, ledger, 'tab', text, 'ask-old', accepted)
  const first = submit()
  expect(await submit()).toBe(false)
  expect(accepted).not.toHaveBeenCalled()
  release()
  expect(await first).toBe(true)
  expect(await submit()).toBe(true)
  expect(await submit('red')).toBe(false)
  expect(accepted).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
  expect(ledger.snapshot({ receipts: 'tab' })).toHaveLength(1)
  await ledger.flush()
})

it('a reloaded chat gets back every question still waiting for its answer', async () => {
  const f = await chatHost()
  f.host.broadcast('ask-user-question', 'tab', { requestId: 'color', question: 'Pick a color', options: ['Red', 'Blue'] })
  f.host.broadcast('permission-request', 'tab', { requestId: 'bash', toolName: 'Bash', input: {} })
  await f.reload()
  expect(f.questions()).toEqual(['color', 'bash'])
  expect(f.seen.find(frame => frame.channel === 'ask-user-question')!.args)
    .toEqual(['tab', { requestId: 'color', question: 'Pick a color', options: ['Red', 'Blue'] }])

  f.host.broadcast('ask-user-resolved', 'tab', { requestId: 'color' })
  await f.reload()
  expect(f.questions(), 'a settled question does not come back').toEqual(['bash'])

  f.host.broadcast('tab:closed', 'tab')
  await f.reload()
  expect(f.questions(), 'a closed tab has no questions left').toEqual([])
})

it('a page that was hidden while its question was answered is told which cards still stand', async () => {
  const f = await chatHost()
  f.host.setResyncHandler(views => f.host.runResync(views, send => catchUp(f.host as never, views, resyncParts('tab'), send)))
  f.host.setWebviewVisible(f.view, true)
  f.host.broadcast('ask-user-question', 'tab', { requestId: 'q', question: '?' })
  f.host.broadcast('permission-request', 'tab', { requestId: 'p', toolName: 'Bash', input: {} })
  await settle()
  f.host.setWebviewVisible(f.view, false)
  f.host.broadcast('ask-user-resolved', 'tab', { requestId: 'q' })
  f.seen.length = 0
  f.host.setWebviewVisible(f.view, true)
  await settle()
  expect(f.seen.filter(frame => frame.channel === 'questions:standing').map(frame => frame.args))
    .toEqual([[[['permission-request', 'tab', 'p']]]])
})

it('an answer on its way keeps the card away, and an undelivered answer brings it back', async () => {
  const f = await chatHost()
  f.host.broadcast('ask-user-question', 'tab', { requestId: 'q', question: '?' })
  await f.say({ kind: 'send', channel: 'ask-user-response', args: ['q', 'Red', 'tab'] })
  await f.reload()
  expect(f.questions()).toEqual([])
  f.host.broadcast('question-undelivered', 'tab', { requestId: 'q', kind: 'askUser', reason: 'busy' })
  await f.reload()
  expect(f.questions()).toEqual(['q'])
})

it('a question sent while the chat was hidden is caught up when it is shown', async () => {
  const f = await chatHost()
  const resync = vi.fn()
  f.host.setResyncHandler(resync)
  // Shown once before: what it missed until it was attached is behind it.
  f.host.setWebviewVisible(f.view, true)
  f.host.setWebviewVisible(f.view, false)
  resync.mockClear()
  f.host.broadcast('ask-user-question', 'tab', { requestId: 'q', question: '?' })
  expect(f.seen).toEqual([])
  expect(f.host.openQuestions().map(frame => frame.channel)).toEqual(['ask-user-question'])
  f.host.setWebviewVisible(f.view, true)
  expect(resync, 'the missed card makes the page stale').toHaveBeenCalledExactlyOnceWith([f.view], true)
})

it('a replay of one tab (tab switch) does not resend the questions', async () => {
  const f = await chatHost()
  f.host.broadcast('ask-user-question', 'tab', { requestId: 'q', question: '?' })
  f.seen.length = 0
  await f.say({ kind: 'send', channel: 'jsonl:request-replay', args: ['tab'] })
  await new Promise(resolve => setImmediate(resolve))
  expect(f.questions()).toEqual([])
})

it('a page that starts gets back the questions right behind its start reply', async () => {
  const f = await chatHost()
  f.host.broadcast('ask-user-question', 'tab', { requestId: 'q', question: '?' })
  f.seen.length = 0
  const emitted: unknown[][] = []
  const emit = ipc.emit
  ipc.invokeHandler = async () => ({ config: {}, tabs: [], persisted: [], activeTabId: 'tab' })
  ipc.emit = (...args: unknown[]) => { emitted.push(args) }
  try {
    await f.say({ kind: 'invoke', id: 1, generation: 'doc', channel: 'view:start', args: [] })
    await settle()
  } finally {
    ipc.emit = emit
  }
  const reply = f.seen[0] as unknown as { kind: string; result: { replayingTabId?: string } }
  expect(reply.kind).toBe('invoke-reply')
  // The chat is told its tab's history is on its way, and the host sends it.
  expect(reply.result.replayingTabId).toBe('tab')
  expect(emitted.map(([channel, , tabId]) => [channel, tabId])).toEqual([['jsonl:request-replay', 'tab']])
  // The receipts and questions wait until its local copy is painted…
  expect(f.questions()).toEqual([])
  ;(emitted[0]![1] as { replay: (tabId: string, painted: boolean) => void }).replay('tab', true)
  await settle()
  // …and then come, once.
  expect(f.questions()).toEqual(['q'])
})
