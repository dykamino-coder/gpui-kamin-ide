import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WorkspacePresentation } from '../src/presentation.js'

import { DEFAULT_WINDOW_LIMITS, SubmissionWindow } from '../src/submission-window.js'

function fixture() {
  const stats = { reads: 0, saves: 0, ids: [] as string[] }
  const host = new WorkspacePresentation((channel, ...args) => {
    stats.ids.push((args[1] as { id: string }).id)
    host.observe({ kind: 'event', channel, args })
  }, () => { stats.reads++; return [] }, {
    load: () => ({ submissions: [], consumedRows: [] }),
    save: () => { stats.saves++ },
  })
  function send(id: string, text = id) {
    assert.ok(host.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', text, id] }))
  }
  function update(id: string, state: string, uuid?: string) {
    host.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id, state, uuid }] })
  }
  function batch(texts: string[]) {
    host.flush()
    stats.ids.length = stats.saves = stats.reads = 0
    const rows = texts.map((content, i) => ({ type: 'user', uuid: 'u' + i, _ord: i, message: { content } }))
    host.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', rows] })
    host.flush()
  }
  return { stats, host, send, update, batch }
}

test('settled tabs skip history until a later receipt needs it', () => {
  const { host, stats, send, update, batch } = fixture()
  send('one')
  stats.reads = 0
  update('one', 'sending')
  update('one', 'read')
  const rows = [{ get uuid(): string { throw new Error('unexpected transcript scan') } }]
  const observe = (tab: string) => host.observe({ kind: 'event', channel: 'jsonl-entries', args: [tab, rows] })
  observe('tab')
  assert.equal(stats.reads, 0)
  update('one', 'read', 'u0')
  assert.equal(stats.reads, 1)
  observe('other')
  batch(['one'])
  assert.deepEqual(stats.ids, ['one'])
  observe('tab')
})

test('one replay row belongs to the oldest matching receipt across delivery modes', () => {
  for (const first of ['fallback', 'uncertain']) {
    const { send, update, batch, stats } = fixture()
    send('first', 'again')
    update('first', first)
    send('second', 'again')
    update('second', first === 'fallback' ? 'uncertain' : 'fallback')
    batch(['again'])
    assert.deepEqual(stats.ids, ['first'])
    batch(['again'])
    assert.deepEqual(stats.ids, [])
    batch(['again', 'again'])
    assert.deepEqual(stats.ids, ['second'])
  }
})

test('a late progress snapshot cannot make a consumed fallback claim another message', () => {
  const { host, send, update, batch, stats } = fixture()
  send('already', 'same')
  update('already', 'fallback')
  batch(['same'])
  host.observe({ kind: 'event', channel: 'session:submission',
    args: ['tab', { id: 'already', state: 'uncertain', snapshot: true }] })
  send('next', 'same')
  update('next', 'fallback')
  batch(['same', 'same'])
  assert.deepEqual(stats.ids, ['next'])
})

test('a fallback with an assigned UUID ignores an unrelated echo of the same text', () => {
  const { send, update, batch, stats } = fixture()
  send('first', 'again')
  update('first', 'fallback', 'u1')
  batch(['again'])
  assert.deepEqual(stats.ids, [])
  batch(['again', 'again'])
  assert.deepEqual(stats.ids, ['first'])
})

test('the transcript index follows mutation, eviction, removal, tab close and reset', () => {
  const window = new SubmissionWindow({ ...DEFAULT_WINDOW_LIMITS, retained: 1 })
  const add = (id: string) => window.add('t', id, { id, state: 'uncertain', text: 'again' })
  const held = add('1')
  assert.ok(window.needsTranscript('t'))
  held.receipt.committed = true
  window.update(held, held.receipt)
  assert.ok(!window.needsTranscript('t'))
  add('2')
  window.add('other', 'done', { id: 'done', state: 'read', committed: true })
  assert.ok(!window.needsTranscript('t'))
  window.remove(add('3'))
  assert.ok(!window.needsTranscript('t'))
  add('4')
  window.forgetTab('t')
  assert.ok(!window.needsTranscript('t'))
  add('5')
  window.clear()
  assert.ok(!window.needsTranscript('t'))
})

test('the local queued receipt does not write the durable barrier twice', () => {
  const { host, stats, send } = fixture()
  send('one')
  host.flush()
  assert.equal(stats.saves, 1)
})

test('synchronous host echoes publish each matched item once without rereading history', () => {
  const { stats, send, update, batch } = fixture()
  const ids = Array.from({ length: 40 }, (_, i) => 'id' + i)
  for (const id of ids) { send(id); update(id, 'fallback') }
  batch(ids)
  assert.equal(stats.ids.length, ids.length)
  assert.deepEqual(stats, { ids, reads: 0, saves: 1 })
})

test('a UUID wait stops at the last required row and publishes in submission order', () => {
  const { host, stats, send, update } = fixture()
  send('first')
  send('second')
  update('second', 'read', 'b')
  update('first', 'read', 'a')
  stats.ids.length = 0
  const entries = [{ get uuid(): string { throw new Error('unnecessary row scan') } } as any].concat(
    ['b', 'b', 'a'].map(uuid => ({ uuid, type: 'user', message: { content: 'stored' } })))
  host.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', entries] })
  assert.deepEqual(stats.ids, ['first', 'second'])
})

test('a row claimed by UUID cannot also settle another identical fallback prompt', () => {
  const { stats, send, update, batch } = fixture()
  send('native', 'same')
  update('native', 'sent', 'u0')
  send('legacy', 'same')
  update('legacy', 'fallback')
  batch(['same'])
  assert.deepEqual(stats.ids, ['native'])
  batch(['same', 'same'])
  assert.deepEqual(stats.ids, ['legacy'])
})
