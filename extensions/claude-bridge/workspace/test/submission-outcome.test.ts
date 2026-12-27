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
import { fixture as workspace, tab as chat, original } from './fixtures/delivery.js'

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
      chat: () => target.conversation, entries: () => [], transcriptOnDisk: async () => [],
      delivery: {
        target: id => id === tab ? { ...target } : { ...target, conversation: 'rescue', session: undefined },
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
  const created = (page: typeof first) => {
    page.peer.send(JSON.stringify({ type: 'session:created', sessionId: 'session' }))
    page.peer.send(JSON.stringify({ type: 'session:conversation-id', conversationId: page.conversation }))
  }
  created(first)
  first.message('pending')
  await f.wire('pending')
  first.message('committed')
  await f.wire('committed')
  first.reply({ id: 'committed', state: 'read', committed: true })
  await first.receipt('committed', 'read')
  const deadline = AbortSignal.timeout(5000)
  while (!f.ledger().some((item: any) => item.receipt.committed)) {
    deadline.throwIfAborted()
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  await first.kill()
  const next = await f.start()
  created(next)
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
  const { native } = await import('./fixtures/delivery.js')
  const { ledger, change } = await native(t)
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
