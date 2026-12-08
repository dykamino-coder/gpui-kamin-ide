import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WINDOW_FULL_WARNING, WorkspacePresentation } from '../src/presentation.js'

// The host's accept budget holds only messages still on their way. Finished
// ones leave it (their identity stays a duplicate barrier), a full window
// refuses a send before it goes out and gives the text back, and each tab's
// receipts are reconciled against that tab alone.

function host(limits: Partial<ConstructorParameters<typeof WorkspacePresentation>[3]> = {}) {
  const events: any[] = []
  const state: WorkspacePresentation = new WorkspacePresentation((channel, ...args) => {
    events.push({ channel, args })
    state.observe({ kind: 'event', channel, args })
  }, () => [], undefined, { open: 2, openBytes: 1024, retained: 2, retainedBytes: 1024, identities: 8, ...limits })
  const send = (tab: string, text: string, id: string) => state.accept({ kind: 'send', channel: 'pty-submit-text', args: [tab, text, id] })
  const receipt = (tab: string, update: object) => state.observe({ kind: 'event', channel: 'session:submission', args: [tab, update] })
  const refusals = () => events.filter(e => e.channel === 'session:submission' && e.args[1].rejected).map(e => [e.args[0], e.args[1].id, e.args[1].text, e.args[1].warning])
  const held = () => state.snapshot().filter(f => f.channel === 'session:submission').map(f => `${(f.args as any)[0]}:${(f.args as any)[1].id}`)
  return { state, send, receipt, refusals, held }
}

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
