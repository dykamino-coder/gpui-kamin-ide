import { flushStateWrites } from '../state-writer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NativeSubmissions } from './native-submissions'

// A message left as the connection broke, and the chat came back in another
// session (INC-2026-0382): it stayed "Sending…" until the next broken connection.
let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lost-session-')) })
afterEach(async () => { vi.useRealTimers(); await flushStateWrites(); fs.rmSync(dir, { recursive: true, force: true }) })

type Row = { id: string; state: string; warning?: string; actions?: string[] }

/** A chat whose message `one` left for session `first`, which is gone. */
async function lost(window?: string, pressed?: [string, unknown[]]) {
  const target = { conversation: 'chat', engine: 'claude', cwd: '/project',
    session: 'first' as string | undefined, receiptSession: undefined as string | undefined }
  const sent: string[] = [], returned: string[] = []
  const ledger: NativeSubmissions = new NativeSubmissions({
    storageDir: () => dir,
    config: () => ({ serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }),
    publish: (channel, ...args) => { ledger.observe({ kind: 'event', channel, args }) },
    entries: () => [],
    chat: () => 'chat-a',
    delivery: {
      target: () => target, rescue: () => 'rescued', wake: vi.fn(), steer: vi.fn(),
      send: (_tab, _text, id) => { sent.push(`${target.session}:${id}`); return true },
      restore: (_tab, items) => { returned.push(...items.map(item => item.text)); return true },
    },
  })
  const say = (channel: string, value: object) => ledger.observe({ kind: 'event', channel, args: ['tab', value] })
  const list = (known: string[], receiptWindow?: string, turnInterrupted?: boolean) =>
    say('session:submission', { id: '', known, sessionId: target.receiptSession, receiptWindow, turnInterrupted })
  const connect = (session: string, syncing = false) => {
    target.receiptSession = session
    target.session = syncing ? undefined : session
    say('connection-state-changed', { status: 'connected', sessionId: session })
  }
  connect('first')
  list([], window)
  await ledger.submitMessage('tab', 'the first', 'one')
  if (pressed) await ledger.delivery!.control(...pressed)
  target.session = undefined
  target.receiptSession = undefined
  say('connection-state-changed', { status: 'connecting' })
  const row = (id = 'one') => ledger.snapshot().filter(frame => frame.channel === 'session:submission')
    .map(frame => (frame.args as unknown[])[1] as Row).find(receipt => receipt.id === id)
  return { ledger, sent, returned, list, connect, row, say }
}

it('is in doubt when the new session comes without a list, and a later message goes out', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  const chat = await lost()
  chat.connect('second')
  expect(chat.row()).toMatchObject({ state: 'queued' })
  vi.advanceTimersByTime(1000)
  expect(chat.row()).toMatchObject({ state: 'uncertain', actions: ['dismiss'] })
  vi.useRealTimers()
  await chat.ledger.submitMessage('tab', 'the second', 'two')
  expect(chat.sent).toEqual(['first:one', 'second:two'])
})

it('goes out again, before what was written after it, when the chat slept and did not get it', async () => {
  const chat = await lost('window')
  await chat.ledger.submitMessage('tab', 'the second', 'two')
  chat.connect('second')
  await chat.ledger.flush()
  expect(chat.sent).toEqual(['first:one'])
  chat.list([], 'window')
  await vi.waitFor(() => expect(chat.sent).toEqual(['first:one', 'second:one', 'second:two']))
})

it('uses the inventory during hook sync but sends neither message until sync finishes', async () => {
  const chat = await lost('window')
  chat.connect('second', true)
  chat.list([], 'window')
  await chat.ledger.submitMessage('tab', 'the second', 'two')
  await chat.ledger.flush()
  expect(chat.row()?.state).toBe('queued')
  expect(chat.sent).toEqual(['first:one'])
  chat.connect('second')
  await vi.waitFor(() => expect(chat.sent).toEqual(['first:one', 'second:one', 'second:two']))
})

it.each(['another window', 'listed'])('does not go out again: %s', async (mode) => {
  const chat = await lost('window')
  chat.connect('second')
  chat.list(mode === 'listed' ? ['one'] : [], mode === 'listed' ? 'window' : 'changed')
  await chat.ledger.flush()
  expect(chat.sent).toEqual(['first:one'])
  expect(chat.row()?.state).toBe(mode === 'listed' ? 'queued' : 'uncertain')
})

it.each([['submission-action', ['tab', 'one', 'cancel']], ['session:escape', ['tab']]] as const)(
  '%s while the connection is away takes it back once it proves not to have arrived', async (channel, args) => {
    const chat = await lost('window')
    await chat.ledger.delivery!.control(channel, [...args])
    expect(chat.row()).toMatchObject({ state: 'queued', warning: expect.stringMatching(/comes back to the input/) })
    chat.connect('second')
    chat.list([], 'window')
    await vi.waitFor(() => expect(chat.returned).toEqual(['the first']))
    expect(chat.sent).toEqual(['first:one'])
    expect(chat.row()?.state ?? 'gone').not.toBe('queued')
  })

it('taken back while the connection is away, but it arrived: the row goes on without the promise', async () => {
  const chat = await lost('window')
  await chat.ledger.delivery!.control('submission-action', ['tab', 'one', 'cancel'])
  chat.connect('second')
  chat.list(['one'], 'window')
  await chat.ledger.flush()
  expect(chat.returned).toEqual([])
  expect(chat.row()).toMatchObject({ state: 'queued' })
  expect(chat.row()?.warning).toBeUndefined()
})

it.each([['submission-action', ['tab', 'one', 'cancel']], ['session:escape', ['tab']]] as const)(
  '%s just before the connection turns out dead keeps the message from going out again', async (channel, args) => {
    const chat = await lost('window', [channel, [...args]])
    chat.connect('second')
    chat.list([], 'window')
    await vi.waitFor(() => expect(chat.returned).toEqual(['the first']))
    expect(chat.sent).toEqual(['first:one'])
  })

// The turn was cut while this computer was away (INC-2026-0385): nothing starts by itself.
it('comes back when the turn before it was cut, both what left and what never did', async () => {
  const chat = await lost('window')
  await chat.ledger.submitMessage('tab', 'the second', 'two')
  chat.connect('second')
  chat.list([], 'window', true)
  await vi.waitFor(() => expect(chat.returned).toEqual(['the first', 'the second']))
  expect(chat.sent).toEqual(['first:one'])
})

it('of a cut turn, one the server has goes on, and one it had to refuse comes back once', async () => {
  const chat = await lost('window')
  await chat.ledger.submitMessage('tab', 'the second', 'two')
  chat.connect('second')
  chat.list(['one'], 'window', true)
  chat.say('session:submission', { id: 'one', sessionId: 'second', text: 'the first', state: 'cancelled', rejected: true, cancelable: false })
  await vi.waitFor(() => expect(chat.returned).toContain('the second'))
  // The server says this once, and starts a new list.
  chat.list(['one'], 'next')
  await chat.ledger.flush()
  expect(chat.returned.filter(text => text === 'the second')).toHaveLength(1)
  expect(chat.sent).toEqual(['first:one'])
})

it('a message of a chat whose turn was not cut still goes out by itself', async () => {
  const chat = await lost('window')
  await chat.ledger.submitMessage('tab', 'the second', 'two')
  chat.connect('second')
  chat.list([], 'window')
  await vi.waitFor(() => expect(chat.sent).toEqual(['first:one', 'second:one', 'second:two']))
})

it('of a cut turn, one the agent had read stays read when the new list begins', async () => {
  const chat = await lost('window')
  chat.connect('second')
  chat.list(['one'], 'window', true)
  chat.say('session:submission', { id: 'one', sessionId: 'second', text: 'the first', state: 'read', committed: true, cancelable: false, snapshot: true })
  chat.list(['one'], 'next')
  await chat.ledger.flush()
  expect(chat.row()?.state ?? 'read').toBe('read')
  expect(chat.returned).toEqual([])
  expect(chat.sent).toEqual(['first:one'])
})

it('sent again under the first list, it stays on its way when the new list begins at once', async () => {
  const chat = await lost('window')
  chat.connect('second')
  chat.list([], 'window')
  chat.list([], 'next')
  await vi.waitFor(() => expect(chat.sent).toEqual(['first:one', 'second:one']))
  chat.list([], 'next')
  await chat.ledger.flush()
  expect(chat.row()).toMatchObject({ state: 'queued' })
  expect(chat.sent).toHaveLength(2)
})

// Why the server repeats the ids in its new list.
it.each([[['one'], 'queued'], [[], 'uncertain']])('a message known a moment ago is %j in the next list: %s', async (second, state) => {
  const chat = await lost('window')
  chat.connect('second')
  chat.list(['one'], 'window', true)
  chat.list(second as string[], 'next')
  await chat.ledger.flush()
  expect(chat.row()?.state).toBe(state)
})
