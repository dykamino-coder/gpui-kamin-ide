import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBridgeClient, createBridgeTransport } from '../src/index'
import { event, fakeHost, options } from './fake-host'

async function connected() {
  const host = fakeHost()
  const client = createBridgeClient({ ...options(host), syncTimeoutMs: 300 })
  const ready = client.connect()
  const peer = host.sockets[0]!
  peer.open()
  await ready
  return { client, peer, host }
}

test('simultaneous sync calls use one replay and expose independent snapshots', async () => {
  const { client, peer } = await connected()
  const pending = Array.from({ length: 100 }, () => client.sync())
  peer.push(event('workspace:snapshot-start', [{ id: 'a' }], 'a'))
  peer.push(event('workspace:snapshot-end'))
  const results = await Promise.all(pending)
  try {
    assert.equal(peer.sent.length, 1)
    results[0]!.tabs.length = 0
    assert.equal(results[1]!.tabs.length, 1)
    assert.equal(client.tabs().length, 1)
  } finally { client.disconnect() }
})

test('a page names the messages it has not heard the outcome of, and reads a packed snapshot in order', async () => {
  const { client, peer, host } = await connected()
  const heard: string[] = []
  client.onSubmission((tab, update) => heard.push(`${tab}:${update.id}:${update.state}`))
  try {
    client.submitPrompt('a', 'first', 'm1')
    client.submitPrompt('a', 'second', 'm2')
    client.submitPrompt('closed', 'third', 'm3')
    peer.push(event('session:submission', 'a', { id: 'm1', state: 'read' }))
    peer.push(event('session:submission', 'b', { id: 'theirs', state: 'native' }))
    peer.push(event('session:submission', 'b', { id: '', capable: true }))
    peer.push(event('tab:closed', 'closed'))
    void client.sync().catch(() => {})
    assert.deepEqual(peer.sent.at(-1).args, [{ syncId: 1, waiting: [['a', 'm2'], ['b', 'theirs']] }])
    peer.drop(1006)
    while (host.sockets.length < 2) await new Promise(resolve => setTimeout(resolve, 20))
    const next = host.sockets[1]!
    next.open()
    assert.deepEqual(next.sent.at(-1).args, [{ syncId: 2, waiting: [['a', 'm2'], ['b', 'theirs']] }], 'a new connection names them too')
    const done = client.sync()
    const of = (frame: object) => ({ ...frame, syncId: 2 })
    heard.length = 0
    next.push({ kind: 'pack', frames: [of(event('workspace:snapshot-start', [{ id: 'a' }], 'a')),
      of(event('session:submission', 'a', { id: 'm2', state: 'cancelled', rejected: true, snapshot: true })),
      of(event('session:submission', 'b', { id: 'theirs', state: 'read', committed: true, snapshot: true })),
      of(event('workspace:snapshot-end'))] })
    assert.equal((await done).active, 'a')
    assert.deepEqual(heard, ['a:m2:cancelled', 'b:theirs:read'])
    void client.sync().catch(() => {})
    assert.deepEqual(next.sent.at(-1).args, [{ syncId: 3, waiting: [] }])
  } finally { client.disconnect() }
})

test('a sync during transcript replay waits for a new snapshot', async () => {
  const { client, peer } = await connected()
  const a = client.sync()
  peer.push(event('workspace:snapshot-start', [{ id: 'a' }], 'a'))
  const b = client.sync()
  peer.push(event('workspace:snapshot-end'))
  assert.equal((await a).active, 'a')
  peer.push(event('workspace:snapshot-start', [{ id: 'b' }], 'b'))
  peer.push(event('workspace:snapshot-end'))
  assert.equal((await b).active, 'b')
  client.disconnect()
})

for (const loss of ['disconnect', 1006, 4001, 4002] as const) {
  test('unfinished sync cannot cross connection boundaries on ' + loss, async () => {
    const { client, peer } = await connected()
    const first = client.sync()
    peer.push(event('workspace:snapshot-start', [{ id: 'private' }], 'private'))
    peer.push(event('workspace:preview-state', { build: 'old' }))
    const second = client.sync()
    if (loss === 'disconnect') client.disconnect()
    else peer.drop(loss)
    const status = await Promise.race([
      Promise.allSettled([first, second]),
      new Promise<null>(resolve => setImmediate(resolve, null)),
    ])
    try {
      assert.deepEqual(status?.map(s => s.status), ['rejected', 'rejected'])
      if (loss !== 1006) {
        assert.deepEqual(client.tabs(), [])
        assert.equal(client.activeTabId(), null)
        assert.equal(client.preview.state(), null)
        client.preview.onState(() => assert.fail('stale preview'))
      }
    } finally { client.disconnect() }
  })
}

test('a callback stays subscribed until its last owner leaves, even after repeated disposal', () => {
  let push!: (frame: unknown) => void
  const transport = createBridgeTransport({
    getState: () => undefined, setState: () => {}, postMessage: () => {},
    onHostMessage: receive => { push = receive; return () => {} },
  })
  let calls = 0
  const cb = () => { calls++ }
  const a = transport.sub('example', cb)
  const b = transport.sub('example', cb)
  push(event('example'))
  assert.equal(calls, 1)
  a()
  a()
  push(event('example'))
  assert.equal(calls, 2)
  b()
  push(event('example'))
  assert.equal(calls, 2)
})

test('connection attempts share one waiter until settled, then start fresh', async () => {
  const host = fakeHost()
  const client = createBridgeClient(options(host))
  const first = client.connect()
  assert.equal(client.connect(), first)
  assert.equal(host.sockets.length, 1)
  host.sockets[0]!.drop(4001)
  await assert.rejects(first, /sign-in required/)
  const retry = client.connect()
  assert.notEqual(first, retry)
  host.sockets[1]!.open()
  await retry
  client.disconnect()
})

test('sync retries after a failed send or a missing end and ignores a late end', async () => {
  const host = fakeHost()
  const client = createBridgeClient({ ...options(host), syncTimeoutMs: 20 })
  await assert.rejects(client.sync(), /disconnected/)
  const ready = client.connect()
  const peer = host.sockets[0]!
  peer.open()
  await ready
  const first = client.sync()
  peer.push(event('workspace:snapshot-start', [{ id: 'old' }], 'old'))
  await assert.rejects(first, /timed out/)
  const retry = client.sync()
  peer.push(event('workspace:snapshot-end'))
  peer.push(event('workspace:snapshot-start', [{ id: 'new' }], 'new'))
  peer.push(event('workspace:snapshot-end'))
  assert.equal((await retry).active, 'new')
  client.disconnect()
})

test('raw listeners cannot modify the cached snapshot or preview', async () => {
  const { client, peer } = await connected()
  client.on('workspace:snapshot-start', list => { (list as unknown[]).length = 0 })
  client.preview.onState(state => { state.build = 'overwritten' })
  const sync = client.sync()
  peer.push(event('workspace:snapshot-start', [{ id: 'a' }], 'a'))
  peer.push(event('workspace:snapshot-end'))
  peer.push(event('workspace:preview-state', { build: 'original' }))
  assert.equal((await sync).tabs.length, 1)
  assert.equal(client.tabs().length, 1)
  assert.equal(client.preview.state()?.build, 'original')
  client.disconnect()
})

for (const tagged of [true, false]) {
  test('a late replay cannot replace the retry or reach subscribers, tagged=' + tagged, async () => {
    const host = fakeHost()
    const client = createBridgeClient({ ...options(host), syncTimeoutMs: 25,
      fileViewIdentity: { get: () => 'view-1', set: () => {} } })
    const ready = client.connect()
    const peer = host.sockets[0]!
    peer.open()
    await ready
    const seen: string[] = []
    client.onJsonlEntries(tab => seen.push(tab))
    await assert.rejects(client.sync(), /timed out/)
    const retry = client.sync()
    const replay = (index: number, tab: string) => {
      const options = peer.sent[index].args[0]
      assert.equal(options.fileViewId, 'view-1')
      const tag = tagged ? { syncId: options.syncId } : {}
      const emit = (channel: string, ...args: unknown[]) => peer.push({ ...event(channel, ...args), ...tag })
      emit('workspace:snapshot-start', [{ id: tab }], tab)
      emit('tab:list-changed', [{ id: tab }])
      emit('jsonl-entries', tab, [{ type: 'user' }])
      emit('workspace:snapshot-end')
    }
    replay(0, 'expired')
    const cached = client.tabs()
    replay(1, 'current')
    assert.equal((await retry).active, 'current')
    assert.deepEqual(cached, [])
    assert.deepEqual(seen, ['current'])
    assert.ok(Number.isSafeInteger(peer.sent[0].args[0].syncId))
    assert.notEqual(peer.sent[0].args[0].syncId, peer.sent[1].args[0].syncId)
    client.disconnect()
  })
}

test('a delayed end cannot complete the current snapshot and unrelated live events still arrive', async () => {
  const { client, peer } = await connected()
  const states: unknown[] = []
  client.on('status', state => states.push(state))
  const sync = client.sync()
  const syncId = peer.sent[0].args[0]?.syncId
  peer.push({ ...event('workspace:snapshot-start', [], null), syncId })
  peer.push({ ...event('workspace:snapshot-end'), syncId: 999 })
  peer.push(event('status', 'live'))
  const result = await Promise.race([sync, new Promise<null>(resolve => setImmediate(resolve, null))])
  peer.push({ ...event('workspace:snapshot-end'), syncId })
  await sync
  assert.equal(result, null)
  assert.deepEqual(states, ['live'])
  client.disconnect()
})
