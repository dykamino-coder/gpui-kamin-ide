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

function open(root: string, onCancelled = () => {}) {
  const drafts = new WorkspaceDrafts(root, '/work', 'ws://fixture', 'fixture')
  const storage = new WorkspaceSubmissionState(root, '/work', 'ws://fixture', 'fixture')
  const seen: SubmissionUpdate[] = []
  const ledger = new WorkspacePresentation((channel, _, receipt) => {
    if (channel === 'session:submission') observe(receipt as SubmissionUpdate)
  }, () => [], storage, undefined, key => drafts.returned(key))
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
    if (ledger.observe(frame, returns) === false) return
    seen.push(receiptForView(update))
    if (update.state === 'cancelled') onCancelled()
  }
  ledger.restored.load(new Set([tab]))
  return { ledger, drafts, returns, seen, observe, storage }
}

const cases = [false, true].flatMap(newer => [false, true].map(crash => ({ newer, crash })))
for (const { newer, crash } of cases) test(`offline Escape survives a host restart (newer input: ${newer}, crash: ${crash})`, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-escape-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  const root = path.join(dir, 'host')
  fs.mkdirSync(root)
  const restart = crash ? path.join(dir, 'restart') : root
  let settle = () => {}
  const cancelled = new Promise<void>(resolve => { settle = resolve })
  const first = open(root, () => {
    // The draft is durable. Freeze the files before the asynchronous journal
    // writer gets a turn: the receipt on disk is still queued.
    if (crash) fs.cpSync(root, restart, { recursive: true })
    settle()
  })
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'ws://fixture', token: 'fixture', cwd: '/work',
    socket: net.factory, conversationId: 'existing' })
  t.after(() => chat.close())
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  net.latest().drop()
  chat.onReceipt(first.observe)
  assert.equal(await first.ledger.accept(send), true)
  first.returns.sent(tab, id)
  assert.equal(chat.submit('second with context', { id, original }), id)
  assert.equal(first.seen.at(-1)?.warning, HOLD_WARNING)
  if (newer) await first.drafts.update(tab, 0, { text: 'new draft', attachments: [] })
  chat.escape()
  await cancelled
  assert.deepEqual(first.seen.map(r => r.state), ['queued', 'queued', 'cancelled'])
  assert.equal(!!first.seen.at(-1)?.kept, newer)
  assert.equal(net.latest().last('session:submitText'), undefined)
  await first.ledger.flush()
  chat.close()

  let settleReturn = () => {}
  const returned = new Promise<void>(resolve => { settleReturn = resolve })
  const after = open(restart, () => settleReturn())
  if (crash) assert.equal(after.storage.load().submissions[0]?.receipt.state, 'queued')
  if (!newer) assert.equal(after.ledger.restored.awaitsServer(tab), false)
  after.ledger.restored.serverTracks(tab, new Set())
  after.observe({ id, state: 'queued', warning: HOLD_WARNING })
  // Only a crash beside newer input leaves the return to the server's answer.
  if (crash && newer) await returned
  assert.equal(await after.ledger.accept(send), false)
  const states = after.ledger.snapshot().flatMap(f =>
    f.channel === 'session:submission' && Array.isArray(f.args) ? [f.args[1].state] : [])
  assert.deepEqual(states, ['cancelled'])
  if (newer) {
    assert.equal(after.drafts.get(tab).value.text, 'new draft')
    assert.equal(await after.returns.resolve(tab, id, 'restore'), 'done')
    assert.equal(await after.returns.resolve(tab, id, 'restore'), 'missing')
  }
  const expected = { ...original, text: newer ? 'second\nnew draft' : 'second' }
  assert.deepEqual(after.drafts.get(tab).value, expected)
  await after.ledger.flush()
  const again = open(restart)
  again.ledger.restored.serverTracks(tab, new Set())
  assert.deepEqual(again.drafts.get(tab).value, expected)
  assert.equal(await again.returns.resolve(tab, id, 'restore'), 'missing')
  assert.equal(await again.ledger.accept(send), false)
  await again.ledger.flush()
})
