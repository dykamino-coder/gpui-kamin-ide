import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NativeSubmissions } from './native-submissions'

// The KaminIDE host keeps the delivery state of every message, as the browser
// workspace host does (presentation.ts): the receipts, the barrier against a
// second delivery of the same message and the terminal queue. Before, only the
// chat page held them: a reloaded panel or a restarted KaminIDE lost what was
// on its way, and nothing stopped a resend of a message already delivered.

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-submissions-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const config = {
  serverUrl: 'ws://synthetic.invalid',
  token: 'synthetic-not-a-credential',
}
const send = (tabId: string, text: string, id: string) => ({
  kind: 'send',
  channel: 'pty-submit-text',
  args: [tabId, text, id],
})

function host(chatOf: (tabId: string) => string = (id) => id) {
  const published: Array<[string, ...unknown[]]> = []
  const ledger = new NativeSubmissions({
    storageDir: () => dir,
    config: () => config,
    publish: (channel, ...args) => {
      published.push([channel, ...args])
      ledger.observe({ kind: 'event', channel, args })
    },
    entries: () => [],
    chat: chatOf,
  })
  return { ledger, published }
}
const receipts = (frames: Array<{ channel?: string; args?: unknown[] }>, tabId: string) =>
  frames.filter((f) => f.channel === 'session:submission' && f.args?.[0] === tabId).map((f) => f.args?.[1] as any)

it('a message is accepted once: the same one again is not delivered a second time', () => {
  const { ledger, published } = host()
  expect(ledger.accept(send('tab-1', 'run the tests', 'm1'))).toBe(true)
  expect(published).toContainEqual([
    'session:submission',
    'tab-1',
    expect.objectContaining({ id: 'm1', state: 'queued' }),
  ])
  expect(ledger.accept(send('tab-1', 'run the tests', 'm1'))).toBe(false)
  expect(() => ledger.accept(send('tab-1', 'something else', 'm1'))).toThrow(/already used/)
})

it('resolves the session key once per tab per write and follows a new binding on the next save', () => {
  let session = 'first'
  const calls: string[] = []
  const { ledger } = host(tab => {
    calls.push(tab)
    return tab === 'a' ? session : 'other'
  })
  expect(ledger.accept(send('a', 'one', 'a1'))).toBe(true)
  expect(ledger.accept(send('a', 'two', 'a2'))).toBe(true)
  session = 'bound'
  calls.length = 0
  expect(ledger.accept(send('b', 'three', 'b1'))).toBe(true)
  expect(calls).toEqual(['a', 'b'])
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'workspace-submissions.json'), 'utf8'))
  expect(saved.submissions.map((row: { tabId: string }) => row.tabId)).toEqual(['bound', 'bound', 'other'])
})

it('a full set of dormant chats cannot block the active chat or discard their submission identities', () => {
  const before = host()
  expect(before.ledger.accept(send('old', 'keep me', 'one'))).toBe(true)
  const file = path.join(dir, 'workspace-submissions.json')
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  saved.consumedRows = Array.from({ length: 500 }, (_, i) => ['chat-' + i, ['uuid:seen']])
  fs.writeFileSync(file, JSON.stringify(saved))
  const { ledger } = host()
  expect(ledger.accept(send('new', 'hello', 'two'))).toBe(true)
  ledger.observe({ kind: 'event', channel: 'session:submission', args: ['new', { id: 'two', state: 'fallback' }] })
  ledger.observe({ kind: 'event', channel: 'jsonl-entries', args: ['new', [
    { type: 'user', uuid: 'latest', _ord: 1, message: { content: 'hello' } },
  ]] })
  ledger.flush()
  const rows = JSON.parse(fs.readFileSync(file, 'utf8')).consumedRows
  expect(rows).toHaveLength(500)
  expect(rows.at(-1)).toEqual(['new', ['uuid:latest']])
  const after = host()
  after.ledger.bound('old')
  after.ledger.bound('new')
  expect(after.ledger.accept(send('old', 'keep me', 'one'))).toBe(false)
  expect(after.ledger.accept(send('new', 'hello', 'two'))).toBe(false)
})

it('a panel opened again gets every receipt still on its way', () => {
  const { ledger } = host()
  ledger.accept(send('tab-1', 'first', 'm1'))
  ledger.observe({
    kind: 'event',
    channel: 'session:submission',
    args: ['tab-1', { id: 'm1', state: 'sending' }],
  })
  const [receipt] = receipts(ledger.snapshot(), 'tab-1')
  expect(receipt).toMatchObject({ id: 'm1', state: 'sending', snapshot: true })
})

it('after a restart the chat keeps its receipts and barrier under its new tab id', () => {
  const chat = new Map([
    ['tab-old', 'chat-a'],
    ['tab-other', 'chat-b'],
  ])
  const before = host((id) => chat.get(id) ?? id)
  before.ledger.accept(send('tab-old', 'on its way', 'm1'))
  before.ledger.accept(send('tab-other', 'another chat', 'm2'))
  before.ledger.flush()
  // KaminIDE starts again: new tab ids; only chat-a is shown so far.
  chat.clear()
  chat.set('tab-new', 'chat-a')
  const after = host((id) => chat.get(id) ?? id)
  after.ledger.bound('tab-new')
  const [restored] = receipts(after.ledger.snapshot(), 'tab-new')
  expect(restored).toMatchObject({
    id: 'm1',
    state: 'uncertain',
    cancelable: false,
  })
  expect(after.ledger.accept(send('tab-new', 'on its way', 'm1'))).toBe(false)
  // A save now keeps the chat not shown yet; it comes back when it is.
  after.ledger.accept(send('tab-new', 'new one', 'm3'))
  after.ledger.flush()
  chat.set('tab-b', 'chat-b')
  const third = host((id) => chat.get(id) ?? id)
  third.ledger.bound('tab-b')
  expect(receipts(third.ledger.snapshot(), 'tab-b').map((r) => r.id)).toEqual(['m2'])
})

it('an unreadable state file is kept aside and the chat still sends', () => {
  fs.writeFileSync(path.join(dir, 'workspace-submissions.json'), '{ torn')
  const { ledger } = host()
  ledger.bound('tab-1')
  expect(ledger.accept(send('tab-1', 'still works', 'm1'))).toBe(true)
  expect(fs.readdirSync(dir).some((name) => name.startsWith('workspace-submissions.json.unreadable-'))).toBe(true)
})

it('removing a terminal-queue item reaches every view through its receipt', () => {
  const { ledger, published } = host()
  ledger.accept(send('tab-1', 'queued text', 'm1'))
  ledger.observe({
    kind: 'event',
    channel: 'session:submission',
    args: ['tab-1', { id: 'm1', state: 'fallback' }],
  })
  ledger.dismissQueue('tab-1', ['m1'])
  const last = receipts(
    published.map(([channel, ...args]) => ({ channel, args })),
    'tab-1',
  ).at(-1)
  expect(last?.fallbackQueue).toMatchObject({ dismissed: true })
})
