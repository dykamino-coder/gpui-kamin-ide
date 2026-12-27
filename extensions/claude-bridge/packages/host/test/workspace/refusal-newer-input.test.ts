// A refusal comes back into its draft owner once, and never over or into what
// the user wrote after sending. Before, a refusal that arrived late was merged
// in front of the newer text, a draft that already held the message got it a
// second time, and two tabs of one chat each put the same refusal back.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { WorkspaceDrafts } from '../../draft-state.js'
import { WorkspaceRefusalRestores } from '../../refusal-restores.js'

type WorkspaceDraft = ReturnType<WorkspaceDrafts['get']>['value']
const file = (name: string) => ({ path: `/workspace/${name}`, name, ext: 'png' })

function fixture(t: TestContext, held: Record<string, WorkspaceDraft>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-newer-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const drafts = new WorkspaceDrafts(root, '/workspace', 'ws://fixture', 'synthetic-newer-secret')
  const kept = new Map<string, WorkspaceDraft>()
  const notices: Array<Record<string, any>> = []
  // Every tab of this fixture shows one chat: one draft, one owner.
  const byTab = {
    get: () => drafts.get('chat'),
    update: (_tab: string, ...rest: [unknown, unknown, never?]) => drafts.update('chat', ...rest),
    owner: () => 'chat',
  }
  const restores = new WorkspaceRefusalRestores(byTab, (_tab, id) => {
    const draft = kept.get(id) ?? held[id]
    kept.delete(id)
    delete held[id]
    return draft && { draft, unrestored: [] }
  }, () => {}, () => {}, {
    saved: (_tab, id) => kept.get(id),
    waiting: () => [...kept.keys()],
    keep: (_tab, id, draft) => { kept.set(id, draft) },
    notice: (_tab, update) => { notices.push(update) },
  })
  const refusal = (tab: string, id: string, warning?: string) => ({ kind: 'event', channel: 'session:submission',
    args: [tab, { id, text: 'wire text', state: 'cancelled', rejected: true, ...(warning ? { warning } : {}) }] })
  const draft = () => drafts.get('chat').value
  return { drafts, restores, kept, notices, refusal, draft }
}

test('a refusal that arrives after newer typing leaves it alone and stays restorable whole', async t => {
  const sent = { text: 'first', attachments: [file('a.png')] }
  const f = fixture(t, { one: sent })
  const newer = { text: 'typed meanwhile', attachments: [file('mine.png')] }
  await f.drafts.update('chat', 0, newer)
  await f.restores.observe(f.refusal('tab', 'one'))
  assert.deepEqual(f.draft(), newer, 'the newer text wins')
  assert.deepEqual([...f.kept], [['one', sent]], 'the refused message is kept with its attachments')
  assert.equal(f.notices.length, 1)
  assert.deepEqual({ id: f.notices[0]!.id, rejected: f.notices[0]!.rejected, kept: f.notices[0]!.kept },
    { id: 'one', rejected: true, kept: { bytes: 5 } })
  assert.match(f.notices[0]!.warning, /written after this message was sent.*Put back/)
  // The user takes it back: it joins the draft, once.
  assert.equal(await f.restores.resolve('tab', 'one', 'restore'), 'done')
  assert.deepEqual(f.draft(), { text: 'first\ntyped meanwhile', attachments: [file('a.png'), file('mine.png')] })
  assert.equal(await f.restores.resolve('tab', 'one', 'restore'), 'missing')
  await f.restores.observe(f.refusal('tab', 'one'))
  assert.equal(f.draft().text, 'first\ntyped meanwhile')
})

test('a message refused again keeps one card, with its latest reason; another message has its own', async t => {
  const same = () => ({ text: 'same words', attachments: [file('a.png')] })
  const f = fixture(t, { one: same(), two: same(), other: { text: 'same words', attachments: [] } })
  await f.drafts.update('chat', 0, { text: 'typed meanwhile', attachments: [] })
  await f.restores.observe(f.refusal('tab', 'one', 'Not sent: a hook blocked it. First.'))
  await f.restores.observe(f.refusal('tab', 'two', 'Not sent: a hook blocked it. Second.'))
  await f.restores.observe(f.refusal('tab', 'other'))
  assert.deepEqual([...f.kept.keys()], ['two', 'other'])
  assert.deepEqual(f.notices.map(({ id, kept }) => [id, kept === null]), [['one', false], ['one', true], ['two', false], ['other', false]])
  assert.match(f.notices[2]!.warning, /Second\. It waits here/)
  assert.equal(f.draft().text, 'typed meanwhile')
})

test('a message that is back in the input has no card left', async t => {
  const f = fixture(t, { one: { text: 'words', attachments: [] }, two: { text: 'words', attachments: [] } })
  await f.drafts.update('chat', 0, { text: 'typed meanwhile', attachments: [] })
  await f.restores.observe(f.refusal('tab', 'one'))
  await f.drafts.update('chat', 1, { text: '', attachments: [] })
  await f.restores.observe(f.refusal('tab', 'two'))
  assert.equal(f.draft().text, 'words')
  assert.equal(f.kept.size, 0)
  assert.deepEqual(f.notices.at(-1), { id: 'one', state: 'cancelled', rejected: true, kept: null })
  // A stop before the journal drops the card: its mark is on disk with the text.
  assert.deepEqual(['one', 'two'].map(id => f.drafts.returned('chat')?.lookup(id)), ['refusal', 'refusal'])
})

test('a card never says that its message is in the input, whatever server refused it', async t => {
  const f = fixture(t, { one: { text: 'words', attachments: [] } })
  await f.drafts.update('chat', 0, { text: 'typed meanwhile', attachments: [] })
  await f.restores.observe(f.refusal('tab', 'one', 'Returned to your input: Escape stopped the turn before this message was sent.'))
  assert.match(f.notices[0]!.warning, /^Not sent: Escape stopped the turn before this message was sent\. It waits here/)
  assert.doesNotMatch(f.notices[0]!.warning, /KB|bytes/)
})

test('what the draft held when the message was sent is not newer input: the refusal joins it, once', async t => {
  const sent = { text: 'fresh', attachments: [file('a.png')] }
  const f = fixture(t, { one: sent, two: { text: 'later', attachments: [] } })
  // A message sent from other text than the input holds (the input keeps its own text).
  const seed = { text: 'second chat', attachments: [] }
  await f.drafts.update('chat', 0, seed)
  f.restores.sent('tab', 'one')
  await f.restores.observe(f.refusal('tab', 'one'))
  await f.restores.observe(f.refusal('tab', 'one'))
  assert.deepEqual(f.draft(), { text: 'fresh\nsecond chat', attachments: [file('a.png')] })
  assert.equal(f.kept.size, 0)
  assert.deepEqual(f.notices, [])
  // Typed after the next send: that text is newer and the refusal is kept.
  f.restores.sent('tab', 'two')
  await f.drafts.update('chat', f.drafts.get('chat').revision, { text: 'typed after', attachments: [] })
  await f.restores.observe(f.refusal('tab', 'two'))
  assert.deepEqual(f.draft(), { text: 'typed after', attachments: [] })
  assert.deepEqual([...f.kept.keys()], ['two'])
})

test('refusals that follow each other into an untouched draft come back in order', async t => {
  const f = fixture(t, { one: { text: 'first', attachments: [file('a.png')] }, two: { text: 'second', attachments: [] } })
  await f.restores.observe(f.refusal('tab', 'one'))
  await f.restores.observe(f.refusal('tab', 'two'))
  assert.deepEqual(f.draft(), { text: 'first\nsecond', attachments: [file('a.png')] })
  assert.equal(f.kept.size, 0)
  assert.deepEqual(f.notices, [])
})

test('a draft that already holds the refused message does not get it twice', async t => {
  const sent = { text: 'first', attachments: [file('a.png')] }
  const f = fixture(t, { one: sent })
  await f.drafts.update('chat', 0, sent)
  await f.restores.observe(f.refusal('tab', 'one'))
  assert.deepEqual(f.draft(), sent)
  assert.equal(f.kept.size, 0)
  assert.deepEqual(f.notices, [])
})

test('two tabs of one chat put a refusal back once', async t => {
  const f = fixture(t, { one: { text: 'first', attachments: [file('a.png')] } })
  await f.restores.observe(f.refusal('tab-a', 'one'))
  await f.restores.observe(f.refusal('tab-b', 'one'))
  await f.restores.observe(f.refusal('tab-a', 'one'))
  assert.deepEqual(f.draft(), { text: 'first', attachments: [file('a.png')] })
  // The host of the second tab has no copy of its own: the wire text must not come in beside it.
  assert.equal(f.kept.size, 0)
  assert.deepEqual(f.notices, [])
  // Closing one of the tabs does not let the other one return it again.
  await f.restores.observe({ kind: 'event', channel: 'tab:closed', args: ['tab-b'] })
  await f.restores.observe(f.refusal('tab-a', 'one'))
  assert.deepEqual(f.draft(), { text: 'first', attachments: [file('a.png')] })
})
