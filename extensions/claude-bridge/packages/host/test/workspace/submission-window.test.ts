import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { PendingReturns, ReturnMarker } from '../../draft-recovery.js'
import { SubmissionWindow } from '../../submission-window.js'
import { WorkspaceSubmissionState } from '../../submission-state.js'
import { WINDOW_FULL_WARNING, WorkspacePresentation } from '../../presentation.js'

// The host's accept budget holds only messages still on their way. Finished
// ones leave it (their identity stays a duplicate barrier), a full window
// refuses a send before it goes out and gives the text back, and each tab's
// receipts are reconciled against that tab alone.

function host(limits: Partial<ConstructorParameters<typeof WorkspacePresentation>[3]> = {}, storage?: WorkspaceSubmissionState) {
  const events: any[] = []
  const state: WorkspacePresentation = new WorkspacePresentation((channel, ...args) => {
    events.push({ channel, args })
    state.observe({ kind: 'event', channel, args })
  }, () => [], storage, { open: 2, openBytes: 1024, retained: 2, retainedBytes: 1024, identities: 8, identitiesTotal: 100, ...limits })
  const send = (tab: string, text: string, id: string) => state.accept({ kind: 'send', channel: 'pty-submit-text', args: [tab, text, id] })
  const receipt = (tab: string, update: object) => state.observe({ kind: 'event', channel: 'session:submission', args: [tab, update] })
  const refusals = () => events.filter(e => e.channel === 'session:submission' && e.args[1].rejected).map(e => [e.args[0], e.args[1].id, e.args[1].text, e.args[1].warning])
  const held = () => state.snapshot().filter(f => f.channel === 'session:submission').map(f => `${(f.args as any)[0]}:${(f.args as any)[1].id}`)
  return { state, send, receipt, refusals, held }
}

test('tab replay visits only its receipts, full recovery still includes every tab', t => {
  const h = host({ open: 110, openBytes: 16_384 })
  for (let i = 0; i < 100; i++) assert.ok(h.send(String(i), 'other', 'same'))
  assert.ok(h.send('shown', 'first', 'same'))
  assert.ok(h.send('shown', 'second', 'later'))
  h.state.observe({ kind: 'event', channel: 'session:title', args: ['1', 'other title'] })
  h.receipt('shown', { capable: true })
  const all = t.mock.method(SubmissionWindow.prototype, 'all')
  const frames = h.state.snapshot({ receipts: 'shown' })
  assert.deepEqual(frames.map(f => (f.args as any[])[1].text), ['first', 'second'])
  assert.ok(frames.every(f => (f.args as any[])[1].snapshot))
  assert.deepEqual(h.state.snapshot({ receipts: 'missing' }), [])
  const visible = h.state.snapshot({ shown: 'shown' })
  assert.equal(visible.length, 4)
  assert.equal(visible[0].channel, 'session:title')
  assert.deepEqual(visible[1].args, ['shown', { capable: true, snapshot: true }])
  assert.deepEqual(visible.slice(2), frames)
  assert.equal(all.mock.callCount(), 0)
  assert.equal(h.state.snapshot().length, 104)
  assert.equal(all.mock.callCount(), 1)
})

test('late progress cannot reopen a cancelled or read item and exhaust the send budget', () => {
  for (const state of ['cancelled', 'read']) {
    const h = host({ open: 1 })
    assert.ok(h.send('a', 'one', '1'))
    h.receipt('a', { id: '1', state })
    for (const late of ['queued', 'sending', 'native']) {
      assert.equal(h.receipt('a', { id: '1', state: late, snapshot: true }), false)
    }
    assert.equal((h.state.snapshot()[0].args as any[])[1].state, state)
    assert.ok(h.send('a', 'two', '2'))
  }
})

test('a full window refuses before sending and returns the text; a finished message frees its place', () => {
  const h = host()
  assert.equal(h.send('a', 'one', '1'), true)
  assert.equal(h.send('b', 'two', '2'), true)
  assert.equal(h.send('a', 'three', '3'), false)
  assert.deepEqual(h.refusals(), [['a', '3', 'three', WINDOW_FULL_WARNING]])
  h.receipt('a', { id: '1', state: 'read', committed: true })
  assert.equal(h.send('a', 'three', '4'), true)
  // Finished, but still the same identity: a replay is not executed again.
  assert.equal(h.send('a', 'one', '1'), false)
  assert.throws(() => h.send('a', 'other text', '1'), /identity/)
})

test('the byte limit covers both the original UTF-8 draft and wire text until the refusal is resolved', () => {
  const h = host({ openBytes: 8, retainedBytes: 7 })
  const source = { text: 'ёж', attachments: [] }
  assert.equal(h.state.accept({ kind: 'send', channel: 'pty-submit-text', args: ['a', 'wire', 'x', source] }), true)
  h.receipt('a', { id: 'x', state: 'cancelled', rejected: true, kept: { bytes: 4 } })
  assert.equal(h.send('a', '1', 'y'), false)
  assert.deepEqual(h.state.keptDraft('a', 'x'), source)
  h.receipt('a', { id: 'x', state: 'cancelled', rejected: true, kept: null })
  assert.equal(h.held().includes('a:x'), false)
  assert.equal(h.send('a', '12345678', 'z'), true)
})

test('a byte budget counts only unfinished text', () => {
  const h = host({ open: 10, openBytes: 8 })
  assert.equal(h.send('a', '12345', 'x'), true)
  assert.equal(h.send('a', '12345', 'y'), false)
  h.receipt('a', { id: 'x', state: 'cancelled' })
  assert.equal(h.send('a', '12345', 'y2'), true)
})

test('finished receipts beyond the retention leave memory; their identities still block a replay', () => {
  const h = host({ open: 10 })
  for (const id of ['1', '2', '3']) {
    assert.equal(h.send('a', `text ${id}`, id), true)
    h.receipt('a', { id, state: 'read', committed: true })
  }
  assert.deepEqual(h.held(), ['a:2', 'a:3'])
  assert.equal(h.send('a', 'text 1', '1'), false)
  // An unfinished message is never evicted, whatever the retention.
  assert.equal(h.send('a', 'open', 'open'), true)
  assert.equal(h.send('b', 'open too', 'open'), true)
  for (const id of ['4', '5']) { h.send('a', `text ${id}`, id); h.receipt('a', { id, state: 'cancelled' }) }
  assert.deepEqual(h.held().sort(), ['a:4', 'a:5', 'a:open', 'b:open'])
})

test('closing a tab releases its window places', () => {
  const h = host()
  h.send('a', 'one', '1'); h.send('a', 'two', '2')
  assert.equal(h.send('b', 'three', '3'), false)
  h.state.observe({ kind: 'event', channel: 'tab:closed', args: ['a'] })
  assert.equal(h.send('b', 'three', '4'), true)
})

test('a restarted host still blocks a replay of a finished message whose receipt was dropped', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-window-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const storage = new WorkspaceSubmissionState(root, root, 'ws://fixture', 'synthetic-window-token')
  const before = host({ open: 10, retained: 1 }, storage)
  for (const id of ['1', '2', '3']) {
    assert.equal(await before.send('a', `text ${id}`, id), true)
    before.receipt('a', { id, state: 'read', uuid: 'row-' + id, committed: true })
  }
  await before.state.flush()
  assert.deepEqual(storage.load().consumedRows, [['a', ['uuid:row-1', 'uuid:row-2']]])
  assert.deepEqual(before.held(), ['a:3'])
  const after = host({ open: 10, retained: 1 }, storage)
  after.state.restored.load(new Set(['a']))
  for (const id of ['1', '2', '3']) assert.equal(await after.send('a', `text ${id}`, id), false, `replay of ${id}`)
  assert.throws(() => after.send('a', 'different', '1'), /identity/)
  assert.ok(await after.send('a', 'text 1', 'new'))
  after.receipt('a', { id: 'new', state: 'fallback' })
  after.state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['a', [
    { type: 'user', uuid: 'row-1', _ord: 1, message: { content: 'text 1' } },
  ]] })
  assert.ok(after.state.submissionDraft('a', 'new', true))
  // A closed tab's identities are not carried into the next start.
  after.state.observe({ kind: 'event', channel: 'tab:closed', args: ['a'] })
  await after.state.flush() // status changes are written once per burst
  const third = host({ open: 10, retained: 1 }, storage)
  third.state.restored.load(new Set(['a']))
  assert.equal(await third.send('a', 'text 1', '1'), true)
})

test('a delayed status cannot re-open an evicted message and take the last delivery slot', () => {
  const h = host({ open: 1, retained: 0 })
  assert.ok(h.send('a', 'one', '1'))
  h.receipt('a', { id: '1', state: 'read', committed: true })
  h.receipt('a', { id: '1', state: 'sending' })
  assert.deepEqual(h.held(), [])
  assert.equal(h.send('a', 'one', '1'), false)
  assert.ok(h.send('a', 'next', '2'))
})

test('a transcript batch can settle an open item and evict a later dismissed match', () => {
  const h = host({ retained: 1 })
  for (const id of ['one', 'two']) {
    assert.ok(h.send('a', id, id))
    h.receipt('a', { id, state: 'fallback' })
  }
  h.state.accept({ kind: 'invoke', id: 1, generation: 'test', channel: 'workspace:queue-dismiss', args: ['a', ['two']] })
  const entries = ['one', 'two'].map((content, _ord) => ({ type: 'user', uuid: content, _ord, message: { content } }))
  const replay = () => h.state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['a', entries] })
  replay()
  assert.deepEqual(h.held(), ['a:one'])
  assert.equal(h.send('a', 'two', 'two'), false)
  assert.ok(h.send('a', 'two', 'again'))
  h.receipt('a', { id: 'again', state: 'fallback' })
  replay()
  assert.ok(h.state.submissionDraft('a', 'again', true), 'the evicted item still owns its transcript row')
})

test('a UUID confirmed during eviction cannot settle a second fallback message on replay', () => {
  const h = host({ retained: 1 })
  for (const id of ['one', 'two']) {
    assert.ok(h.send('a', id, id))
    h.receipt('a', { id, uuid: id, state: id === 'one' ? 'sent' : 'read' })
  }
  const entries = ['one', 'two'].map((content, _ord) => ({ type: 'user', uuid: content, _ord, message: { content } }))
  const replay = () => h.state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['a', entries] })
  replay()
  assert.deepEqual(h.held(), ['a:one'])
  assert.ok(h.send('a', 'two', 'again'))
  h.receipt('a', { id: 'again', state: 'fallback' })
  replay()
  assert.ok(h.state.submissionDraft('a', 'again', true))
})

test('the saved duplicate guard stays bounded', () => {
  const h = host({ open: 100, retained: 0, identities: 3, identitiesTotal: 4 })
  for (const tab of ['a', 'b']) for (const id of ['1', '2', '3']) {
    h.send(tab, 'x', id); h.receipt(tab, { id, state: 'cancelled' })
  }
  // Per tab at most 3, overall at most 4: the oldest identities go first.
  assert.equal(h.send('a', 'x', '1'), true)
  assert.equal(h.send('a', 'x', '2'), true)
  assert.equal(h.send('b', 'x', '3'), false)
})

test('a returned queue survives an interrupted dismissal without pretending delivery was cancelled', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-return-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const storage = new WorkspaceSubmissionState(dir, dir, 'ws://fixture', 'synthetic')
  const first = host({ open: 3 }, storage)
  assert.equal(await first.send('a', 'one', 'x'), true)
  assert.equal(await first.send('a', 'two', 'y'), true)
  assert.equal(await first.send('b', 'other', 'x'), true)
  await first.state.flush()
  const marker = ReturnMarker.from({ kind: 'queue', ids: ['x', 'y'] })
  const after = new WorkspacePresentation(() => {}, () => [], storage, undefined, tab => tab === 'a' ? marker : undefined)
  after.restored.load(new Set(['a', 'b']))
  await after.flush()
  assert.equal(after.snapshot().length, 3)
  for (const frame of after.snapshot()) {
    const [tab, receipt] = frame.args as [string, any]
    assert.equal(receipt.state, 'uncertain')
    assert.equal(!!receipt.fallbackQueue.dismissed, tab === 'a')
  }
  assert.equal(after.restored.awaitsServer('a'), false)
  assert.equal(after.restored.awaitsServer('b'), true)
})

test('unacknowledged queue and refusal hashes survive edits, then retire after a successful ledger save', () => {
  let marker = ReturnMarker.from({ kind: 'queue', ids: ['one', 'two'] })
  const pending = new PendingReturns(() => marker)
  pending.track('chat')
  marker = ReturnMarker.from({ kind: 'refusal', ids: ['three'] }, marker)
  pending.track('chat')
  const json = JSON.stringify({ marker })
  const restarted = ReturnMarker.read(JSON.parse(json).marker)!
  assert.equal(restarted.lookup('one'), 'queue')
  assert.equal(restarted.lookup('two'), 'queue')
  assert.equal(restarted.lookup('three'), 'refusal')
  const old = ReturnMarker.read(JSON.parse(json).marker[0])!
  assert.equal(old.lookup('three'), 'refusal')
  assert.throws(() => ReturnMarker.read([{ kind: 'queue', ids: ['short'] }]), /Invalid/)
  pending.saved()
  assert.equal(JSON.stringify({ marker }), '{}')
  assert.equal(marker.lookup('three'), undefined)
})
