import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBridgeClient } from '../src/index'
import { event, fakeHost } from './fake-host'

test('only sync, panel and watch frames consult file view storage', async () => {
  const host = fakeHost()
  let reads = 0
  const client = createBridgeClient({ origin: 'https://studio.test', createSocket: host.createSocket,
    fileViewIdentity: { get: () => { reads++; return 'view' }, set() {} } })
  const ready = client.connect()
  const peer = host.sockets[0]!
  peer.open()
  await ready
  try {
    for (let i = 0; i < 1000; i++) client.send('session:resize', 'tab', 80, 24)
    assert.equal(reads, 0)
    for (const channel of ['file-tree:watch', 'file-viewer:unwatch', 'workspace:file-panel']) {
      client.send(channel, {})
      assert.equal(peer.sent.at(-1).fileViewId, 'view')
    }
    client.send('workspace:sync')
    assert.equal(peer.sent.at(-1).args[0].fileViewId, 'view')
    assert.equal(reads, 4)
  } finally { client.disconnect() }
})

test('workspace gateways keep independent file views without losing the default view', async () => {
  const values = new Map([['workspace-file-view', 'home']])
  const storage = { getItem: (key: string) => values.get(key), setItem: (key: string, id: string) => values.set(key, id) }
  const previous = Object.getOwnPropertyDescriptors(globalThis)
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('https://studio.test/') })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage })
  async function visit(ws: string, id?: string) {
    const host = fakeHost()
    const client = createBridgeClient({ base: { ws }, createSocket: () => host.createSocket('wss://studio.test/bridge') })
    const ready = client.connect()
    const peer = host.sockets[0]!
    peer.open()
    await ready
    try {
      client.send('workspace:sync')
      if (id) peer.push(event('workspace:files-state', { id }))
      return peer.sent[0].args[0]?.fileViewId
    } finally { client.disconnect() }
  }
  try {
    assert.equal(await visit('/'), 'home')
    assert.equal(await visit('/a', 'one'), undefined)
    assert.equal(await visit('/b', 'two'), undefined)
    assert.equal(await visit('wss://other.test/a', 'three'), undefined)
    assert.equal(await visit('/a/'), 'one')
    assert.equal(await visit('/b'), 'two')
    assert.equal(await visit('wss://other.test/a'), 'three')
    assert.equal(await visit('/'), 'home')
  } finally {
    for (const key of ['sessionStorage', 'location'] as const) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key])
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
