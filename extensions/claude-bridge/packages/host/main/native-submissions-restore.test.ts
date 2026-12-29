import { flushStateWrites } from '../state-writer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DeliveryPort } from '../host-delivery'
import { NativeSubmissions } from './native-submissions'
import { WorkspaceDrafts } from '../draft-state'
import type { QueueEntry } from '@kamin/bridge-submissions'

// A restored send stays hidden until its chat's local transcript has been checked.
let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-submissions-restore-')) })
afterEach(async () => { await flushStateWrites(); fs.rmSync(dir, { recursive: true, force: true }) })

const config = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }

function host(chat: Map<string, string>, disk?: (tabId: string) => Promise<readonly QueueEntry[]>, drafts?: WorkspaceDrafts,
  delivery?: DeliveryPort) {
  const published: Array<[string, ...unknown[]]> = []
  const ledger = new NativeSubmissions({
    storageDir: () => dir,
    ...(delivery ? { delivery } : {}),
    config: () => config,
    publish: (channel, ...args) => {
      published.push([channel, ...args])
      ledger.observe({ kind: 'event', channel, args })
    },
    entries: () => [],
    chat: (id) => chat.get(id) ?? id,
    returned: (id) => drafts?.returned(chat.get(id) ?? id),
    ...(disk ? { transcriptOnDisk: disk } : {}),
  })
  return { ledger, published }
}
const receipts = (frames: Array<{ channel?: string; args?: unknown[] }>, tabId: string) =>
  frames.filter((f) => f.channel === 'session:submission' && f.args?.[0] === tabId).map((f) => f.args?.[1] as any)
const shown = (published: Array<[string, ...unknown[]]>, tabId: string) =>
  receipts(published.map(([channel, ...args]) => ({ channel, args })), tabId)

it.each(['same', 'switch', 'switched', 'close', 'cancel', 'escape'])('maps an offline send to a new native tab on restart: %s', async mode => {
  const target = { engine: 'original', model: 'chosen', effort: 'low', cwd: '/project', conversation: 'chat', session: undefined as string | undefined }
  const send = vi.fn(() => true), restore = vi.fn(() => true), rescue = vi.fn(() => 'rescued')
  const port = { target: () => target, send, restore, rescue, notice: vi.fn(), wake: vi.fn(), steer: vi.fn() }
  const first = host(new Map([['old', 'session-a']]), undefined, undefined, port).ledger
  const original = { text: 'original', attachments: [{ name: 'a.txt', ext: 'txt', path: '/project/a.txt' }] }
  await first.accept({ kind: 'send', channel: 'pty-submit-text', args: ['old', 'expanded', 'one', original] })
  await first.delivery!.control('submission-action', ['old', 'one', 'steer'])
  const later = { ...original, text: 'later' }
  await first.accept({ kind: 'send', channel: 'pty-submit-text', args: ['old', 'later', 'two', later] })
  if (mode === 'switched') target.engine = 'replacement'
  const second = host(new Map([['new', 'session-a']]), undefined, undefined, port).ledger
  second.bound('new')
  expect(receipts(second.snapshot(), 'new').map(r => r.state)).toEqual(['queued', 'queued'])
  if (mode === 'switch') {
    await second.flush()
    target.engine = 'replacement'
    second.observe({ kind: 'event', channel: 'tab:list-changed', args: [[{ id: 'new' }]] })
  }
  if (mode.startsWith('switch')) {
    await vi.waitFor(() => expect(restore).toHaveBeenCalledWith('new', [original, later], ['one', 'two'], false))
    expect(rescue).not.toHaveBeenCalled()
    expect(port.notice).toHaveBeenCalledWith('new', expect.stringMatching(/for another engine/i))
  }
  if (mode === 'close') {
    second.observe({ kind: 'event', channel: 'tab:closed', args: ['new'] })
    await second.flush()
    expect(restore).not.toHaveBeenCalled()
    second.bound('again')
  }
  if (mode === 'cancel') await second.delivery!.control('submission-action', ['new', 'one', 'cancel'])
  if (mode === 'escape') await second.delivery!.control('session:escape', ['new'])
  target.session = 'live'
  second.observe({ kind: 'event', channel: 'connection-state-changed', args: ['new', { status: 'connected' }] })
  await vi.waitFor(() => expect(send.mock.calls.length + restore.mock.calls.length).toBe(
    mode === 'same' || mode === 'cancel' ? 2 : 1))
  await second.flush()
  if (mode === 'same') {
    expect(send).toHaveBeenNthCalledWith(1, 'new', 'expanded', 'one', original)
    expect(port.steer).toHaveBeenCalledWith('new', 'one')
  } else {
    expect(restore).toHaveBeenCalledWith(mode === 'close' ? 'again' : 'new', expect.arrayContaining([original]),
      mode === 'cancel' ? ['one'] : ['one', 'two'], mode === 'cancel' || mode === 'escape')
    expect(rescue).not.toHaveBeenCalled()
  }
  expect(send).toHaveBeenCalledTimes(mode === 'same' ? 2 : mode === 'cancel' ? 1 : 0)
})

it.each([false, true])('loses the socket at send after writing the attempt, explicit draft refusal: %s', async refused => {
  const target = { conversation: 'chat', engine: 'original', cwd: '/project', session: 'old' as string | undefined }
  const attempt = () => JSON.parse(fs.readFileSync(path.join(dir, 'workspace-submissions-v2.json'), 'utf8')).submissions[0].delivery.attempt
  let finish!: () => void
  const draft = new Promise<void>(resolve => { finish = resolve })
  const delivered: string[] = []
  const port: DeliveryPort = {
    target: () => target, restore: () => true, rescue: () => 'new', wake: vi.fn(), steer: vi.fn(),
    send(tab, _, id) {
      expect(attempt().session).toBe(target.session)
      if (target.session === 'old') {
        target.session = undefined
        if (refused) ledger.observe({ kind: 'event', channel: 'session:submission',
          args: [tab, { id, state: 'cancelled', rejected: true }] }, { observe: () => draft })
        return false
      }
      delivered.push(id)
      return true
    },
  }
  const { ledger } = host(new Map([['tab', 'chat-a']]), undefined, undefined, port)
  expect(await ledger.submitMessage('tab', 'expanded', 'one')).toBe(true)
  if (!refused) expect(attempt()).toBeUndefined()
  target.session = 'back'
  const connect = () => ledger.observe({ kind: 'event', channel: 'connection-state-changed', args: ['tab', {}] })
  connect()
  connect()
  await ledger.flush()
  finish()
  await draft
  await ledger.flush()
  expect(delivered).toEqual(refused ? [] : ['one'])
  if (refused) expect(receipts(ledger.snapshot(), 'tab')[0].state).toBe('cancelled')
})

it.each(['safe', 'slept', 'another session', 'no window', 'known', 'answered', 'on disk', 'other writer', 'closed', 'unreadable'])(
  'requires positive proof before replaying an attempt after rebinding: %s', async mode => {
    const target = { conversation: 'same', engine: 'original', cwd: '/project', session: 'session' }
    const send = vi.fn(() => true)
    const port = { target: () => target, send, restore: () => true, rescue: () => 'new', wake: vi.fn(), steer: vi.fn() }
    const before = host(new Map([['old', 'chat-a']]), undefined, undefined, port).ledger
    const inventory = (ledger: NativeSubmissions, tab: string, known: string[], receiptWindow?: string) =>
      ledger.observe({ kind: 'event', channel: 'session:submission', args: [tab,
        { id: '', known, sessionId: target.session, receiptWindow }] })
    inventory(before, 'old', [], 'window')
    const time = Date.now()
    expect(await before.submitMessage('old', 'test', 'one')).toBe(true)
    if (mode === 'answered') before.observe({ kind: 'event', channel: 'session:submission', args: ['old',
      { id: 'one', sessionId: target.session, state: 'queued' }] })
    await before.flush()
    expect(await before.submitMessage('old', 'test', 'one')).toBe(false)
    expect(send).toHaveBeenCalledOnce()
    send.mockClear()
    if (mode === 'another session' || mode === 'slept') target.session = 'other'
    const after = host(new Map([['new', 'chat-a']]), async () => {
      if (mode === 'unreadable') throw new Error('unreadable mirror')
      if (mode === 'other writer') return [prompt('test', time)]
      return mode === 'on disk' ? [{ ...prompt('test', time), submissionId: 'one' }] : []
    }, undefined, port).ledger
    after.bound('new')
    inventory(after, 'new', mode === 'known' ? ['one'] : [], mode === 'no window' ? undefined : mode === 'closed' || mode === 'another session' ? 'changed' : 'window')
    if (mode === 'closed') {
      await after.flush()
      expect(receipts(after.snapshot(), 'new')[0].state).toBe('uncertain')
      after.observe({ kind: 'event', channel: 'tab:closed', args: ['new'] })
      await after.flush()
      const again = host(new Map([['again', 'chat-a']]), undefined, undefined, port).ledger
      again.bound('again')
      expect(again.submissionDraft('again', 'one')?.text).toBe('test')
      return
    }
    expect(await after.submitMessage('new', 'next', 'two')).toBe(true)
    await after.flush()
    expect(send.mock.calls.map(call => (call as unknown[])[2])).toEqual(mode === 'safe' || mode === 'slept' || mode === 'other writer' ? ['one', 'two'] : ['two'])
  })

/** A KaminIDE run that sent `text` and stopped before the receipt was settled. */
async function sentBeforeRestart(text: string): Promise<number> {
  const before = host(new Map([['tab-old', 'chat-a']]))
  const sentAt = Date.now()
  await before.ledger.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab-old', text, 'm1'] })
  await before.ledger.flush()
  return sentAt
}
const prompt = (text: string, at: number): QueueEntry => ({
  type: 'user', uuid: 'row-1', timestamp: new Date(at + 1000).toISOString(), message: { content: text },
})

it('only reads the local transcript for chats with uncertain deliveries', async () => {
  const sentAt = await sentBeforeRestart('check a single pending chat')
  const reads: string[] = []
  const pending = prompt('check a single pending chat', sentAt)
  const after = host(new Map([['pending', 'chat-a']]), async id => { reads.push(id); return [pending] })
  for (let i = 0; i < 40; i++) after.ledger.bound('idle-' + i)
  after.ledger.bound('pending')
  await Promise.resolve()
  expect(reads).toEqual(['pending'])
  expect(receipts(after.ledger.snapshot(), 'pending')[0]).toMatchObject({ committed: true })
  await after.ledger.flush()
  const again = host(new Map([['restored', 'chat-a']]), async id => { reads.push(id); return [] })
  again.ledger.bound('restored')
  expect(reads).toEqual(['pending'])
})

it('a restored receipt the transcript on disk already shows is settled before any view sees it', async () => {
  const sentAt = await sentBeforeRestart('run the migration tests')
  let read!: (rows: readonly QueueEntry[]) => void
  const disk = new Promise<readonly QueueEntry[]>((resolve) => (read = resolve))
  const after = host(new Map([['tab-new', 'chat-a']]), () => disk)
  after.ledger.bound('tab-new')

  // While the disk copy is being read, no view is shown it as uncertain.
  expect(receipts(after.ledger.snapshot(), 'tab-new')).toEqual([])
  read([prompt('run the migration tests', sentAt)])
  await disk
  await Promise.resolve()

  expect(shown(after.published, 'tab-new').filter((r) => r.state === 'uncertain')).toEqual([])
  const [settled] = receipts(after.ledger.snapshot(), 'tab-new')
  // Nothing of the doubt is left for a page to draw (INC-2026-0381).
  expect(settled).toMatchObject({ id: 'm1', state: 'read', committed: true, actions: [] })
  expect(settled.warning).toBeUndefined()
  // The barrier against a second delivery stays.
  expect(await after.ledger.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab-new', 'run the migration tests', 'm1'] })).toBe(false)
})

it('a message an earlier run filed as delivered and doubted at once comes back as delivered', async () => {
  await sentBeforeRestart('answered long ago')
  const file = path.join(dir, 'workspace-submissions-v2.json')
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  Object.assign(state.submissions[0].receipt, { state: 'uncertain', committed: true, uuid: 'row-1', actions: ['dismiss'], warning: 'doubt' })
  fs.writeFileSync(file, JSON.stringify(state))
  const after = host(new Map([['tab-new', 'chat-a']]), async () => [])
  after.ledger.bound('tab-new')
  const [restored] = receipts(after.ledger.snapshot(), 'tab-new')
  expect(restored).toMatchObject({ id: 'm1', state: 'read', committed: true, actions: [] })
  expect(restored.warning).toBeUndefined()
})

it('a restored receipt the transcript on disk does not show is shown as uncertain once checked', async () => {
  await sentBeforeRestart('never reached the CLI')
  const after = host(new Map([['tab-new', 'chat-a']]), async () => [])
  after.ledger.bound('tab-new')
  await new Promise(resolve => setImmediate(resolve))
  const [restored] = receipts(after.ledger.snapshot(), 'tab-new')
  expect(restored).toMatchObject({ id: 'm1', state: 'uncertain', cancelable: false })
  expect(shown(after.published, 'tab-new').at(-1)).toMatchObject({ id: 'm1', state: 'uncertain' })
})

it('keeps a rejected draft under its chat across tab id changes until resolved', async () => {
  const first = host(new Map([['old', 'chat-a']])).ledger
  const draft = { text: 'исходный текст', attachments: [{ name: 'a.png', path: '/w/a.png', ext: 'png' }] }
  await first.accept({ kind: 'send', channel: 'pty-submit-text', args: ['old', 'wire text', 'held', draft] })
  const rejected = { id: 'held', state: 'cancelled', rejected: true }
  first.observe({ kind: 'event', channel: 'session:submission', args: ['old', { ...rejected, kept: { bytes: Buffer.byteLength(draft.text) } }] })
  await first.flush()
  const second = host(new Map([['other', 'chat-b'], ['new', 'chat-a']])).ledger
  second.bound('other')
  expect(second.keptDraft('other', 'held')).toBeUndefined()
  second.bound('new')
  expect(second.keptDraft('new', 'held')).toEqual(draft)
  second.observe({ kind: 'event', channel: 'session:submission', args: ['new', { ...rejected, kept: null }] })
  await second.flush()
  const last = host(new Map([['last', 'chat-a']])).ledger
  last.bound('last')
  expect(last.keptDraft('last', 'held')).toBeNull()
})

it('reconciles the draft after a stop before the kept receipt was cleared', async () => {
  const store = () => new WorkspaceDrafts(dir, 'native', config.serverUrl, config.token)
  const first = host(new Map([['old', 'chat-a']])).ledger
  await first.accept({ kind: 'send', channel: 'pty-submit-text', args: ['old', 'hello', 'mid'] })
  first.observe({ kind: 'event', channel: 'session:submission',
    args: ['old', { id: 'mid', state: 'cancelled', rejected: true, kept: { bytes: 5 } }] })
  store().update('chat-a', 0, { text: 'hello', attachments: [] }, { kind: 'refusal', ids: ['mid'] })
  await first.flush()
  const second = host(new Map([['new', 'chat-a']]), undefined, store()).ledger
  second.bound('new')
  expect(second.keptDraft('new', 'mid')).toBeNull()
  expect(receipts(second.snapshot(), 'new')[0]).toMatchObject({ state: 'cancelled', kept: null })
  expect(store().get('chat-a')).not.toHaveProperty('returned')
})
