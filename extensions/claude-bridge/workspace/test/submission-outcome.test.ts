import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
// The native host uses bundler resolution for its extension imports.
const { NativeSubmissions } = await import(new URL('../../packages/host/main/native-submissions.ts', import.meta.url).href)
import { WorkspaceDrafts } from '../../packages/host/draft-state.js'
import { WorkspaceRefusalRestores } from '../../packages/host/refusal-restores.js'
import { WorkspaceSubmissionState } from '../../packages/host/submission-state.js'
import { flushStateWrites } from '../../packages/host/state-writer.js'
import type { DeliveryPort } from '../../packages/host/host-delivery.js'
import { fixture as workspace, tab as chat, original, native as nativeHost } from './fixtures/delivery.js'

const tab = 'tab-a', url = 'ws://synthetic.invalid', credential = 'fixture', root = '/project'
function fixture(t: TestContext, native = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'submission-owner-'))
  t.after(async () => { await flushStateWrites(); fs.rmSync(dir, { recursive: true, maxRetries: 6 }) })
  const target = { conversation: 'chat-a', engine: 'claude', cwd: root, session: 's1' as string | undefined }
  const sent: unknown[] = [], restored: unknown[] = [], replies: any[] = []
  const store = () => new WorkspaceSubmissionState(dir, root, url, credential)
  function create(restore: DeliveryPort['restore'] = (_, items) => { restored.push(...items); return true }) {
    const ledger = new NativeSubmissions({
      storageDir: () => dir, config: () => ({ serverUrl: url, token: credential }), root,
      ...(!native && { storage: store() }),
      publish: (channel: string, ...args: unknown[]) => {
        if (channel === 'session:submission') replies.push(args[1])
        ledger.observe({ kind: 'event', channel, args })
      },
      chat: (id: string) => id === tab ? target.conversation : 'rescue-draft', entries: () => [], transcriptOnDisk: async () => [],
      delivery: {
        target: id => id === tab ? { ...target } : { ...target, conversation: '', session: undefined },
        wake() {}, rescue: () => 'new', steer() {},
        send: (_tab, _text, id) => { sent.push([id, target.session]); return true }, restore,
      } satisfies DeliveryPort,
    })
    if (!native) ledger.restore(new Set([tab]))
    ledger.bound(tab)
    return ledger
  }
  const submit = (ledger: ReturnType<typeof create>) =>
    ledger.submitMessage(tab, 'wire', 'one', { source: original, draft: undefined, accepted() {} })
  const change = (ledger: ReturnType<typeof create>, engine: string, session: string) => {
    Object.assign(target, { engine, session })
    ledger.bound(tab)
    ledger.observe({ kind: 'event', channel: 'session-restarted', args: [tab, { sessionId: session, engine }] })
  }
  return { dir, store, sent, target, submit, change, create, restored, replies }
}

for (const mode of ['same', 'changed', 'keyed']) test('Cancel during a draft queue wait, owner ' + mode, async t => {
  const f = fixture(t)
  f.target.session = undefined
  const drafts = new WorkspaceDrafts(f.dir, root, url, credential)
  const owner = () => f.target.conversation
  let release!: () => void, waiting!: () => void
  const busy = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { waiting = resolve })
  const announced: string[] = []
  const files = {
    get: drafts.get.bind(drafts), update: drafts.update.bind(drafts),
    busy(key: string) { assert.equal(key, 'chat-a'); waiting(); return busy },
  }
  const byTab = {
    owner, get: () => drafts.get(owner()), busy: files.busy,
    update: (_: string, ...args: [unknown, unknown]) => drafts.update(owner(), ...args),
    ...(mode === 'keyed' && { storeForOwner: () => files }),
  }
  const restores = new WorkspaceRefusalRestores(byTab, () => undefined, () => announced.push(owner()))
  const ledger = f.create(restores.returnQueue.bind(restores))
  assert.ok(await f.submit(ledger))
  const pending = ledger.delivery!.control('submission-action', [tab, 'one', 'cancel'])
  assert.ok(pending)
  await started
  if (mode !== 'same') { f.target.conversation = 'chat-b'; f.change(ledger, 'claude', 's2') }
  release()
  await pending
  await ledger.flush()
  if (mode !== 'changed') assert.deepEqual(drafts.get('chat-a').value, original)
  assert.deepEqual(drafts.get('chat-b').value, { text: '', attachments: [] })
  assert.deepEqual(announced, mode === 'same' ? ['chat-a'] : [])
})

for (const native of [false, true]) {
  const host = native ? 'native' : 'workspace'
  for (const intervening of [false, true]) test(host + ' lost page ack, reopen on another engine = ' + intervening, async t => {
    const f = fixture(t, native)
    const first = f.create()
    assert.ok(await f.submit(first))
    first.observe({ kind: 'event', channel: 'session:submission',
      args: [tab, { sessionId: 's1', id: 'one', state: 'read', committed: true }] })
    await first.flush()
    const persisted = f.store().load().submissions[0]!
    assert.equal(persisted.receipt.committed, true)
    assert.equal(persisted.delivery?.engine, 'claude')
    // The membership write wins the race to disk over the deferred receipt migration.
    f.target.engine = intervening ? 'codex' : 'claude'
    f.target.session = 's2'
    const next = f.create()
    if (intervening) f.change(next, 'claude', 's3')
    f.replies.length = 0
    assert.equal(await f.submit(next), false)
    await next.flush()
    assert.equal(f.replies.at(-1)?.committed, true)
    assert.deepEqual(f.sent, [['one', 's1']])
  })

  test(host + ' lost page ack after offline cancellation and two engine changes', async t => {
    const f = fixture(t, native)
    f.target.session = undefined
    const ledger = f.create()
    assert.ok(await f.submit(ledger))
    await ledger.delivery!.control('submission-action', [tab, 'one', 'cancel'])
    await ledger.flush()
    assert.deepEqual(f.restored, [original])
    assert.equal(f.store().load().submissions[0]?.receipt.state, 'cancelled')
    f.change(ledger, 'codex', 's2')
    f.change(ledger, 'claude', 's3')
    await ledger.flush()
    for (const instance of [ledger, f.create()]) {
      f.replies.length = 0
      assert.equal(await f.submit(instance), false)
      assert.equal(f.replies.at(-1)?.state, 'cancelled')
      assert.ok(!f.replies.at(-1)?.committed)
      await instance.flush()
    }
    assert.deepEqual(f.sent, [])
    assert.deepEqual(f.restored, [original])
  })
}

test('a peer without an inventory cannot block new sends after a restart', async t => {
  const f = await workspace(t)
  const first = await f.start()
  first.legacy()
  first.message('pending')
  await f.wire('pending')
  first.message('committed')
  await f.wire('committed')
  first.reply({ id: 'committed', state: 'read', committed: true })
  await first.receipt('committed', 'read')
  await f.committed()
  await first.kill()
  const next = await f.start()
  next.legacy()
  await next.receipt('pending', 'uncertain')
  const before = next.frames.length
  next.message('pending')
  await next.wait(r => next.frames.indexOf(r) >= before && r.channel === 'session:submission' &&
    r.args[0] === chat && r.args[1].id === 'pending', 'duplicate after restart')
  next.message('new')
  await f.wire('new')
  assert.deepEqual(f.sent(), ['pending', 'committed', 'new'])
})

test('queued native frames retain the original address before entering the draft queue', async t => {
  const { ledger, change } = await nativeHost(t)
  const { SubmissionOrder } = await import(new URL('../../packages/host/main/sent-draft.ts', import.meta.url).href)
  const order = new SubmissionOrder(() => ledger.delivery)
  let release!: () => void
  const first = order.send('pty-submit-text', [chat], () => new Promise<void>(resolve => { release = resolve }))
  const args: unknown[] = [chat, 'wire', 'two']
  const second = order.send('pty-submit-text', args, () => {})
  const read = order.before('workspace:draft:get', [chat])
  const stop = order.send('session:escape', [chat], () => assert.fail('stopped another chat'))
  change()
  release()
  await Promise.all([first, second, stop, assert.rejects(read, /chat changed/)])
  assert.deepEqual(args[4], { conversationId: 'chat-a', engine: 'claude', cwd: '/project' })
})

for (const native of [false, true]) {
  for (const close of [false, true]) test('repeat after rescue, native=' + native + ', close=' + close, async t => {
    const f = fixture(t, native)
    f.target.session = undefined
    let returned!: () => void
    const done = new Promise<void>(resolve => { returned = resolve })
    const create = () => f.create((id, items) => {
      assert.equal(id, close ? tab : 'new')
      f.restored.push(...items)
      returned()
      return true
    })
    let first = create()
    const send = (ledger: typeof first) => ledger.submitMessage(tab, 'wire', 'one', { source: original,
      address: { conversation: 'chat-a', engine: 'claude', cwd: root }, draft: undefined, accepted() {} })
    assert.ok(await send(first))
    if (close) {
      first.observe({ kind: 'event', channel: 'tab:closed', args: [tab] })
      await first.flush()
      assert.deepEqual(f.restored, [], 'the text waits for its chat')
      first = create()
    } else { f.target.conversation = 'chat-b'; f.change(first, 'claude', 's2') }
    await done
    await first.flush()
    Object.assign(f.target, { conversation: 'chat-a', session: 's3' })
    if (!close) f.change(first, 'claude', 's3')
    for (const instance of [first, f.create()]) {
      f.replies.length = 0
      assert.equal(await send(instance), false)
      assert.equal(f.replies.at(-1)?.state, 'cancelled')
      await instance.flush()
    }
    assert.deepEqual(f.sent, [])
    assert.deepEqual(f.restored, [original])
  })

  test('close during acceptance, native=' + native, async t => {
    const f = fixture(t, native)
    f.target.session = undefined
    const first = f.create(), accepted = f.submit(first)
    first.observe({ kind: 'event', channel: 'tab:closed', args: [tab] })
    await accepted
    await first.flush()
    assert.ok(f.store().load().submissions.some(s => s.receipt.id === 'one') || f.restored.length)
  })
}

for (const fault of [false, true]) test('native startup with a lost ack, read failure=' + fault, async t => {
  const f = fixture(t, true), first = f.create()
  await f.submit(first)
  first.observe({ kind: 'event', channel: 'session:submission', args: [tab, { id: 'one', state: 'read', committed: true }] })
  await first.flush()
  const file = path.join(f.dir, 'workspace-submissions-v2.json')
  const raw = fs.readFileSync
  let hits = 0, next
  if (fault) fs.readFileSync = ((...args: any[]) => {
    if (args[0] === file) { hits++; throw Object.assign(new Error('storage read failed'), { code: 'EIO' }) }
    return (raw as any)(...args)
  }) as any
  f.target.session = 's2'
  try {
    next = f.create()
    if (fault) assert.equal(await f.submit(next), false)
  } finally { fs.readFileSync = raw }
  assert.equal(hits > 0, fault)
  assert.equal(await f.submit(next), false)
  await next.flush()
  assert.deepEqual(f.sent, [['one', 's1']])
  assert.equal(f.replies.at(-1)?.committed, true)
  assert.ok(!fs.readdirSync(f.dir).some(name => name.includes('unreadable')))
})

test('a changed chat key on a later save cannot erase a dormant send', async t => {
  const f = fixture(t, true)
  f.target.session = undefined
  await f.submit(f.create())
  f.target.conversation = 'chat-b'
  const b = f.create()
  await b.submitMessage(tab, 'other', 'two')
  f.target.conversation = 'chat-a'
  b.observe({ kind: 'event', channel: 'session:submission', args: [tab, { id: 'two', state: 'cancelled' }] })
  await b.flush()
  assert.ok(f.store().load().submissions.some(item => item.receipt.id === 'one'))
})
