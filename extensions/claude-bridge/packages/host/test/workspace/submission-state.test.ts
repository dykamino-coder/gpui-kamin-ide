import { flushStateWrites } from '../../state-writer.js'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { STORAGE_REFUSED_WARNING, WorkspacePresentation } from '../../presentation.js'
import { PERSIST_DELAY_MS } from '../../submission-journal.js'
import { WorkspaceSubmissionState, type SubmissionStorage } from '../../submission-state.js'

function fixture(t: any) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-submissions-'))
  t.after(async () => {
    await flushStateWrites()
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-submissions-'))
    fs.rmSync(root, { recursive: true })
  })
  const storage = new WorkspaceSubmissionState(root, root, 'ws://fixture', 'synthetic-journal-token')
  const file = path.join(root, 'workspace-submissions.json')
  function host(tabIds?: string[]) {
    const state = new WorkspacePresentation((channel, ...args) => state.observe({ kind: 'event', channel, args }), () => [], storage)
    if (tabIds) state.restored.load(new Set(tabIds))
    return state
  }
  return { root, storage, file, host }
}
test('reused receipts still validate changed content, byte counts and digests', async t => {
  const { storage, file } = fixture(t)
  const digest = (value: string) => createHash('sha256').update(value).digest('hex')
  const item = { tabId: 'tab', bytes: 4, digest: digest('ёж'), receipt: { id: 'id', text: 'ёж', committed: false } }
  const save = () => storage.save({ submissions: [item], consumedRows: [] })
  await save()
  item.receipt.committed = true
  await save()
  assert.equal(storage.load().submissions[0].receipt.committed, true)
  item.bytes = 2
  assert.throws(save, /Invalid submission/)
  item.bytes = 4
  item.digest = digest('уж')
  assert.throws(save, /Invalid submission/)
  item.digest = digest('ёж')
  item.receipt.text = 'уж'
  assert.throws(save, /Invalid submission/)
  assert.equal(storage.load().submissions[0].receipt.text, 'ёж')
  item.digest = digest('уж')
  await save()
  assert.equal(storage.load().submissions[0].receipt.text, 'уж')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('уж', 'ёж'))
  assert.throws(() => storage.load(), /unreadable/)
})

const send = (state: WorkspacePresentation, id: string, text = 'same text', tab = 'tab') =>
  state.accept({ kind: 'send', channel: 'pty-submit-text', args: [tab, text, id] })
const update = (state: WorkspacePresentation, receipt: any) => state.observe({ kind: 'event', channel: 'session:submission', args: ['tab', receipt] })
const rows = (state: WorkspacePresentation, uuid: string) => state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', [
  { type: 'user', uuid, _ord: 1, message: { role: 'user', content: 'same text' } },
]] })
const receipt = (state: WorkspacePresentation, id: string): any =>
  (state.snapshot().find(frame => frame.channel === 'session:submission' && (frame.args as any)[1].id === id)?.args as any)?.[1]

test('a full transcript claim cache still accepts messages and protects recent matches after restart', async t => {
  const { host, storage } = fixture(t)
  const history = Array.from({ length: 9999 }, (_, i) => 'uuid:' + i)
  await storage.save({ submissions: [], consumedRows: [['other', ['uuid:only']], ['tab', history]] })
  const first = host(['tab', 'other'])
  assert.ok(await send(first, 'one'))
  update(first, { id: 'one', state: 'fallback' })
  rows(first, 'latest')
  await first.flush()
  assert.ok(await send(first, 'two'))
  const saved = storage.load()
  assert.deepEqual(new Map(saved.consumedRows).get('other'), ['uuid:only'])
  assert.deepEqual(new Map(saved.consumedRows).get('tab'), [...history.slice(1), 'uuid:latest'])
  const after = host(['tab', 'other'])
  assert.equal(await send(after, 'one'), false)
  update(after, { id: 'two', state: 'fallback' })
  rows(after, 'latest')
  assert.ok(!receipt(after, 'two').fallbackQueue.consumed)
  rows(after, 'fresh')
  assert.ok(receipt(after, 'two').fallbackQueue.consumed)
  await after.flush()
})

test('tab and message identifiers with colons stay distinct after a restart', async t => {
  const { host, storage } = fixture(t)
  const state = host()
  assert.equal(await send(state, 'b:c', 'one', 'a'), true)
  assert.equal(await send(state, 'c', 'two', 'a:b'), true)
  assert.equal(storage.load().submissions.length, 2)
  const restored = host(['a', 'a:b'])
  assert.equal(await send(restored, 'b:c', 'one', 'a'), false)
  assert.equal(await send(restored, 'c', 'two', 'a:b'), false)
})

test('durable identities recover uncertainty, retain exact metadata and never resend', async t => {
  const { storage, file, host } = fixture(t)
  const before = host()
  for (const id of ['pending', 'committed', 'consumed', 'dismissed', 'cancelled']) await send(before, id)
  update(before, { id: 'committed', state: 'read', uuid: 'native-uuid' })
  rows(before, 'native-uuid')
  update(before, { id: 'consumed', state: 'fallback' })
  rows(before, 'legacy-uuid')
  update(before, { id: 'dismissed', state: 'fallback' })
  before.accept({ kind: 'invoke', id: 1, generation: 'fixture', channel: 'workspace:queue-dismiss', args: ['tab', ['dismissed']] })
  update(before, { id: 'cancelled', state: 'cancelled' })
  await send(before, 'other', 'other prompt', 'closed-tab')
  await before.flush()
  const disk = fs.readFileSync(file, 'utf8')
  assert.equal(disk.includes('synthetic-journal-token'), false)
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const after = host(['tab'])
  assert.equal(receipt(after, 'pending').state, 'uncertain')
  assert.equal(receipt(after, 'pending').cancelable, false)
  assert.match(receipt(after, 'pending').warning, /restarted/)
  assert.equal(receipt(after, 'committed').committed, true)
  assert.equal(receipt(after, 'consumed').fallbackQueue.consumed, true)
  assert.equal(receipt(after, 'dismissed').fallbackQueue.dismissed, true)
  assert.equal(receipt(after, 'dismissed').state, 'uncertain')
  assert.equal(receipt(after, 'cancelled').state, 'cancelled')
  assert.equal(receipt(after, 'other'), undefined)
  assert.equal(await send(after, 'pending'), false)
  assert.throws(() => send(after, 'pending', 'different text'), /identity/)
  await send(after, 'new')
  update(after, { id: 'new', state: 'fallback' })
  rows(after, 'legacy-uuid')
  assert.equal(receipt(after, 'new').fallbackQueue.consumed, undefined, 'Consumed rows must not consume a later equal prompt after restart')
  update(after, { id: 'pending', uuid: 'late-uuid' })
  rows(after, 'late-uuid')
  assert.equal(receipt(after, 'pending').committed, true, 'Exact upstream UUID can resolve recovered uncertainty')
  after.observe({ kind: 'event', channel: 'tab:closed', args: ['tab'] })
  await after.flush()
  assert.deepEqual(storage.load(), { submissions: [], consumedRows: [] })
  await send(after, 'disconnect')
  after.forgetSessions()
  await after.flush()
  assert.deepEqual(storage.load(), { submissions: [], consumedRows: [] })
})

test('scope changes isolate identities; corrupt or truncated state fails closed without credential output', async t => {
  const { root, file, host, storage } = fixture(t)
  await send(host(), 'identity')
  for (const [workspace, server, token] of [[root + '-other', 'ws://fixture', 'synthetic-journal-token'],
    [root, 'ws://other', 'synthetic-journal-token'], [root, 'ws://fixture', 'other-token']]) {
    assert.deepEqual(new WorkspaceSubmissionState(root, workspace!, server!, token!).load(), { submissions: [], consumedRows: [] })
  }
  const valid = fs.readFileSync(file, 'utf8')
  const cases = [valid.slice(0, -1), JSON.stringify({ ...JSON.parse(valid), version: 99 })]
  for (const change of [(s: any) => s.submissions[0].digest = 'incorrect',
    (s: any) => s.submissions[0].bytes++, (s: any) => s.submissions.push(s.submissions[0]),
    (s: any) => s.submissions[0].receipt.state = 'invented',
    (s: any) => s.submissions[0].receipt.fallbackQueue.afterOrd = -2,
    (s: any) => s.consumedRows = [['tab', ['uuid:a', 'uuid:a']]]]) {
    const state = JSON.parse(valid); change(state); cases.push(JSON.stringify(state))
  }
  for (const invalid of cases) {
    fs.writeFileSync(file, invalid)
    assert.throws(() => storage.load(), /^Error: Workspace submission state is unreadable; restore storage before starting$/)
    assert.equal(fs.readFileSync(file, 'utf8'), invalid, 'Recovery must not erase the evidence or reset duplicate protection')
  }
})

test('preforward storage failure refuses that send visibly; the next send retries the save', async t => {
  const { storage, host } = fixture(t)
  let fail = true
  const published: any[] = []
  const broken: SubmissionStorage = { load: () => storage.load(), save: value => { if (fail) throw new Error('private filesystem detail'); return storage.save(value) } }
  const state: WorkspacePresentation = new WorkspacePresentation((channel, ...args) => {
    published.push(args[1]); state.observe({ kind: 'event', channel, args })
  }, () => [], broken)
  assert.equal(await send(state, 'never-forwarded'), false, 'Without the duplicate barrier on disk nothing is dispatched')
  assert.deepEqual(published, [{ id: 'never-forwarded', text: 'same text', state: 'cancelled', rejected: true,
    cancelable: false, retryable: false, actions: [], warning: STORAGE_REFUSED_WARNING }])
  // The live origin browser owns restoration; an offline host only publishes the outcome.
  assert.equal(receipt(state, 'never-forwarded'), undefined, 'A refused send keeps nothing in memory')
  assert.equal(await send(state, 'never-forwarded-again'), false, 'Still failing storage still refuses')
  fail = false
  assert.equal(await send(state, 'later'), true, 'Storage that works again accepts without a restart')
  assert.deepEqual(storage.load().submissions.map(item => item.receipt.id), ['later'])
  assert.equal(await send(state, 'never-forwarded'), true, 'A refused identity was never used and may be sent again')
  const before = host()
  await send(before, 'safe')
  const recovered = new WorkspacePresentation((channel, ...args) => recovered.observe({ kind: 'event', channel, args }), () => [], broken)
  recovered.restored.load(new Set(['tab']))
  fail = true
  assert.doesNotThrow(() => update(recovered, { id: 'safe', state: 'read', uuid: 'uuid-safe' }))
  assert.equal(await send(recovered, 'refused'), false)
  fail = false
  assert.equal(await send(recovered, 'accepted'), true, 'An observer save failure does not block later sends')
})

for (const recovery of ['idle', 'shutdown']) {
  test('a failed receipt batch survives ' + recovery + ' without another send', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { storage, file, host } = fixture(t)
    const state = host()
    assert.ok(await send(state, 'confirmed'))
    const before = fs.readFileSync(file, 'utf8')
    const failure = t.mock.method(fs.promises, 'rename', async () => { throw new Error('disk busy') })
    update(state, { id: 'confirmed', state: 'read', committed: true, uuid: 'row' })
    t.mock.timers.tick(PERSIST_DELAY_MS)
    await flushStateWrites()
    assert.equal(fs.readFileSync(file, 'utf8'), before)
    if (recovery === 'shutdown') t.mock.timers.tick(60_000)
    failure.mock.restore()
    if (recovery === 'shutdown') await state.flush()
    else { t.mock.timers.tick(2_000); await flushStateWrites() }
    assert.equal(storage.load().submissions[0].receipt.committed, true)
    const restored = host(['tab'])
    assert.equal(receipt(restored, 'confirmed').committed, true)
    assert.equal(await send(restored, 'confirmed'), false)
  })
}

test('a permanent receipt write failure retries once and the next flush saves the latest state', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { storage } = fixture(t)
  let writes = 0
  let failing = false
  const state = new WorkspacePresentation(() => {}, () => [], {
    load: () => storage.load(),
    save: value => {
      writes++
      if (failing) throw new Error('unavailable')
      return storage.save(value)
    },
  })
  assert.ok(await send(state, 'id'))
  failing = true
  update(state, { id: 'id', state: 'sending' })
  for (let i = 0; i < 10; i++) t.mock.timers.tick(5_000)
  assert.equal(writes, 3)
  failing = false
  await state.flush()
  await state.flush()
  assert.equal(writes, 4)
  assert.equal(storage.load().submissions[0].receipt.state, 'sending')
})

test('an actual failed atomic write leaves the last durable duplicate barrier intact', async t => {
  const { storage, file, host } = fixture(t)
  const state = host()
  await send(state, 'durable')
  const before = fs.readFileSync(file, 'utf8')
  const failure = t.mock.method(fs.promises, 'rename', async () => { throw new Error('disk busy') })
  assert.equal(await send(state, 'not-forwarded'), false)
  assert.equal(fs.readFileSync(file, 'utf8'), before)
  assert.equal(storage.load().submissions.length, 1)
  assert.equal(await send(host(['tab']), 'durable'), false)
  failure.mock.restore()
  assert.equal(await send(state, 'not-forwarded'), true)
  assert.equal(storage.load().submissions.length, 2)
})

test('REAL119: a receipt with the engine input (text plus hidden history) keeps the user text and its digest', async t => {
  const { storage, host } = fixture(t)
  const block = '<bridge-context>\n<conversation-history>\nUser: earlier\n</conversation-history>\n</bridge-context>'
  const state = host()
  for (const [id, text] of [['to-codex', 'what did we decide?'], ['to-claude', 'and now? see report.pdf']] as const) {
    assert.equal(await send(state, id, text), true)
    // Older servers (<= 6.3.196) echo the engine input in every receipt.
    update(state, { id, text: `${text}\n\n${block}`, state: 'read', uuid: `uuid-${id}` })
    assert.equal(receipt(state, id).text, text)
    assert.equal(receipt(state, id).uuid, `uuid-${id}`)
  }
  await state.flush()
  const saved = storage.load().submissions
  assert.deepEqual(saved.map(item => [item.receipt.id, item.receipt.text, item.receipt.state]),
    [['to-codex', 'what did we decide?', 'read'], ['to-claude', 'and now? see report.pdf', 'read']])
  assert.equal(await send(state, 'next', 'next message'), true, 'The send after a handoff is accepted')
  assert.equal(await send(state, 'next', 'next message'), false, 'and is dispatched exactly once')
  const restarted = host(['tab'])
  assert.equal(receipt(restarted, 'to-codex').text, 'what did we decide?')
  assert.equal(await send(restarted, 'next', 'next message'), false, 'A restarted host still refuses the duplicate')
  assert.equal(await send(restarted, 'after-restart', 'after restart'), true)
})

test('a late row for a different short prompt cannot hide the real pending message', async t => {
  const { host } = fixture(t)
  const state = host()
  await send(state, 'first', 'привет')
  await send(state, 'second', 'дальше')
  for (const id of ['first', 'second']) update(state, { id, state: 'fallback' })
  state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', [{ type: 'user', uuid: 'b', _ord: 1,
    message: { role: 'user', content: 'дальше' } }]] })
  assert.equal(receipt(state, 'first').fallbackQueue.consumed, undefined)
  assert.equal(receipt(state, 'second').fallbackQueue.consumed, true)
})

test('a short queued message is confirmed by the row that stores it with the hidden history', async t => {
  const { host } = fixture(t)
  const state = host()
  await send(state, 'short', 'short one')
  update(state, { id: 'short', state: 'fallback' })
  state.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', [{ type: 'user', uuid: 'stored', _ord: 1,
    message: { role: 'user', content: 'short one\n\n<bridge-context>\n<conversation-history>\nUser: x\n</conversation-history>\n</bridge-context>' } }]] })
  assert.equal(receipt(state, 'short').fallbackQueue.consumed, true)
})

test('a receipt recovered as uncertain keeps server time and settles from a later transcript row', async t => {
  const { host } = fixture(t)
  const t0 = Date.parse('2026-11-10T10:00:00Z')
  const before = host()
  await send(before, 'pending')
  update(before, { id: 'pending', state: 'native', createdAt: t0 })
  await before.flush()
  const after = host(['tab'])
  assert.equal(receipt(after, 'pending').state, 'uncertain')
  assert.equal(receipt(after, 'pending').createdAt, t0)
  const row = (uuid: string, at: number) => after.observe({ kind: 'event', channel: 'jsonl-entries', args: ['tab', [
    { type: 'user', uuid, timestamp: new Date(at).toISOString(), message: { role: 'user', content: 'same text' } }]] })
  row('earlier', t0 - 60_000)
  assert.equal(receipt(after, 'pending').committed, undefined)
  row('answered', t0 + 1_000)
  assert.equal(receipt(after, 'pending').committed, true)
  await after.flush()
  assert.equal(receipt(host(['tab']), 'pending').committed, true, 'Settlement is durable')
})

test('receipt updates are written together, while each send still reaches disk before dispatch', async t => {
  const { storage, host } = fixture(t)
  let saves = 0
  const counting: SubmissionStorage = { load: () => storage.load(), save: value => { saves++; return storage.save(value) } }
  const state: WorkspacePresentation = new WorkspacePresentation((channel, ...args) => state.observe({ kind: 'event', channel, args }), () => [], counting)
  assert.equal(await send(state, 'first'), true)
  assert.equal(saves, 1, 'the duplicate barrier is on disk before the send is dispatched')
  for (const step of ['sending', 'native', 'read'] as const) for (let i = 0; i < 10; i++) update(state, { id: 'first', state: step })
  assert.equal(saves, 1, 'status updates do not each rewrite the state')
  await state.flush()
  assert.equal(saves, 2)
  assert.equal(receipt(host(['tab']), 'first').state, 'uncertain', 'a restart still never resends it')
  assert.equal(storage.load().submissions[0].receipt.state, 'read')
  await state.flush()
  assert.equal(saves, 2, 'nothing left to write')
})
test('the draft a message was sent from is filed with it and given back on restore', async t => {
  const { file, host } = fixture(t)
  const draft = { revision: 3, digest: 'a'.repeat(64) }
  const before = host()
  assert.equal(await before.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'with draft', 'sent'] }, draft), true)
  await send(before, 'plain', 'no draft')
  await before.flush()
  assert.deepEqual(host().restored.load(new Set(['tab'])), [{ tabId: 'tab', draft }])
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  saved.submissions[0].draft = { revision: -1, digest: 'not-a-digest' }
  fs.writeFileSync(file, JSON.stringify(saved))
  assert.throws(() => host(['tab']), /unreadable/)
})
test('the composer draft of a message is filed without previews, and a malformed one refuses the file', async t => {
  const { file, storage, host } = fixture(t)
  const attachments = [{ path: 'C:/synthetic/a.png', name: 'a.png', ext: 'png', dataUri: 'data:image/png;base64,AAAA' }]
  const before = host()
  assert.equal(await before.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'look\nC:/synthetic/a.png', 'sent', { text: 'look', attachments }] }), true)
  assert.deepEqual(storage.load().submissions[0].source, { text: 'look', attachments: [{ path: 'C:/synthetic/a.png', name: 'a.png', ext: 'png' }] })
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  saved.submissions[0].source = { text: 'look', attachments: [{ path: '' }] }
  fs.writeFileSync(file, JSON.stringify(saved))
  assert.throws(() => host(['tab']), /unreadable/)
})

test('kept drafts survive restart and ignore late delivery until explicitly resolved', async t => {
  const { host } = fixture(t)
  const before = host()
  await send(before, 'held', 'hello')
  update(before, { id: 'held', state: 'cancelled', rejected: true, kept: { bytes: 5 } })
  await before.flush()
  const after = host(['tab'])
  update(after, { id: 'held', state: 'queued' })
  assert.deepEqual(after.keptDraft('tab', 'held'), { text: 'hello', attachments: [] })
  update(after, { id: 'held', state: 'cancelled', rejected: true, kept: null })
  await after.flush()
  assert.equal(host(['tab']).keptDraft('tab', 'held'), null)
})
