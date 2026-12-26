// The host can tell a page about a cancellation only through a kept-draft
// notice. Exercise that ordering with a real offline session and disk journal.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { BridgeSession, HOLD_WARNING } from '@kamin/bridge-client'
import { receiptForView, type SubmissionUpdate } from '@kamin/bridge-submissions'
import { fakeSockets } from '../../../client/test/fake-socket.js'
import { WorkspaceDrafts } from '../../draft-state.js'
import { WorkspacePresentation } from '../../presentation.js'
import { WorkspaceRefusalRestores } from '../../refusal-restores.js'
import { WorkspaceSubmissionState } from '../../submission-state.js'

const tab = 'offline'
const id = 'held'
const original = { text: 'second', attachments: [{ name: 'a.png', path: '/work/a.png', ext: 'png' }] }
const send = { kind: 'send' as const, channel: 'pty-submit-text', args: [tab, 'second with context', id, original] }

function open(root: string) {
  const drafts = new WorkspaceDrafts(root, '/work', 'ws://fixture', 'fixture')
  const storage = new WorkspaceSubmissionState(root, '/work', 'ws://fixture', 'fixture')
  const seen: SubmissionUpdate[] = []
  const ledger = new WorkspacePresentation(() => {}, () => [], storage, undefined, key => drafts.returned(key))
  // The standalone session has no composer. Supply the submitted draft from
  // the journal where a tab would claim it from its connection.
  const returns = new WorkspaceRefusalRestores(drafts, (key, item) => {
    const draft = ledger.submissionDraft(key, item)
    return draft && { draft, unrestored: [] }
  }, () => {}, undefined, {
    saved: (key, item) => ledger.keptDraft(key, item),
    keep() {},
    notice: (_, update) => {
      assert.equal(update.id, id)
      observe({ ...update, id })
    },
  })
  function observe(update: SubmissionUpdate) {
    const frame = { kind: 'event' as const, channel: 'session:submission', args: [tab, update] }
    if (ledger.observe(frame, returns) !== false) seen.push(receiptForView(update))
  }
  ledger.restored.load(new Set([tab]))
  return { ledger, drafts, returns, seen, observe }
}

for (const newer of [false, true]) test(`offline Escape survives a host restart (newer input: ${newer})`, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-escape-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const first = open(root)
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'ws://fixture', token: 'fixture', cwd: '/work',
    socket: net.factory, conversationId: 'existing' })
  t.after(() => chat.close())
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  net.latest().drop()
  chat.onReceipt(first.observe)
  assert.equal(first.ledger.accept(send), true)
  first.returns.sent(tab, id)
  assert.equal(chat.submit('second with context', { id, original }), id)
  assert.equal(first.seen.at(-1)?.warning, HOLD_WARNING)
  if (newer) first.drafts.update(tab, 0, { text: 'new draft', attachments: [] })
  chat.escape()
  assert.deepEqual(first.seen.map(r => r.state), ['queued', 'cancelled'])
  assert.equal(!!first.seen.at(-1)?.kept, newer)
  assert.equal(net.latest().last('session:submitText'), undefined)
  first.ledger.flush()
  chat.close()

  const after = open(root)
  after.observe({ id, state: 'queued', warning: HOLD_WARNING })
  assert.equal(after.ledger.accept(send), false)
  const states = after.ledger.snapshot().flatMap(f =>
    f.channel === 'session:submission' && Array.isArray(f.args) ? [f.args[1].state] : [])
  assert.deepEqual(states, ['cancelled'])
  if (newer) {
    assert.equal(after.drafts.get(tab).value.text, 'new draft')
    assert.equal(after.returns.resolve(tab, id, 'restore'), 'done')
    assert.equal(after.returns.resolve(tab, id, 'restore'), 'missing')
  }
  assert.deepEqual(after.drafts.get(tab).value, { ...original, text: newer ? 'second\nnew draft' : 'second' })
  after.ledger.flush()
})
