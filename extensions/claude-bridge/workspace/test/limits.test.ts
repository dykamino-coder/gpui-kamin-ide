import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { WebSocket } from 'ws'
import { joinParts } from '@kamin/bridge-contracts/message-parts'
import { WorkspaceAuth } from '../src/auth.js'
import { startWorkspaceServer } from '../src/server.js'
import type { WorkspaceBackend } from '../src/protocol.js'

async function connect(t: TestContext, backend: WorkspaceBackend) {
  const server = await startWorkspaceServer({
    auth: new WorkspaceAuth('test-token', async () => ({ id: 'a' })), backend, port: 0,
  })
  t.after(() => server.close())
  const login = await fetch(`${server.origin}/auth/login`, {
    method: 'POST', headers: { Origin: server.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'test-token' }),
  })
  const socket = new WebSocket(server.origin.replace('http:', 'ws:') + '/bridge', {
    headers: { Origin: server.origin, Cookie: login.headers.get('set-cookie')!.split(';')[0] },
  })
  await once(socket, 'open')
  return socket
}

test('backend attach and synchronous dispatch failures close only their socket', async t => {
  for (const backend of [
    { attach() { throw new Error('Private backend detail') } },
    { attach() { return { receive() { throw new Error('Private dispatch detail') }, dispose() {} } } },
  ]) {
    const socket = await connect(t, backend)
    const closed = once(socket, 'close')
    socket.send(JSON.stringify({ kind: 'send', channel: 'fixture', args: [] }))
    const [code, reason] = await closed
    assert.equal(code, 1011)
    assert.equal(String(reason).includes('Private'), false)
  }
})

test('too many outstanding dispatches close the view without starting additional work', async t => {
  let started = 0
  const release: Array<() => void> = []
  const socket = await connect(t, {
    attach() { return {
      async receive() { started++; await new Promise<void>(resolve => release.push(resolve)) },
      dispose() { for (const resolve of release) resolve() },
    } },
  })
  const closed = once(socket, 'close')
  for (let id = 1; id <= 65; id++) socket.send(JSON.stringify({ kind: 'invoke', id, generation: 'a', channel: 'fixture', args: [] }))
  assert.equal((await closed)[0], 4008)
  assert.equal(started, 64)
})

test('a snapshot fitting the socket crosses it as one message even above the native part limit', async t => {
  const text = 'Диалог '.repeat(60_000)
  const socket = await connect(t, {
    attach(view) { return {
      async receive() { await view.postMessage({ kind: 'event', channel: 'fixture', args: [text] }) },
      dispose() {},
    } },
  })
  const first = once(socket, 'message')
  socket.send(JSON.stringify({ kind: 'send', channel: 'fixture', args: [] }))
  const [raw] = await first
  const frame = JSON.parse(raw.toString())
  assert.equal(frame.kind, 'event')
  assert.equal(frame.args[0], text)
  socket.close()
})

for (const [char, mib] of [['y', 17], ['界', 6]] as const)
test(`a frame of any channel larger than one socket frame reaches the page whole, in parts (${char})`, async t => {
  const payload = { blob: char.repeat(mib * 1024 * 1024), mark: 'end' }
  let accepted: boolean | undefined
  const socket = await connect(t, {
    attach(view) { return {
      async receive() {
        accepted = await view.postMessage({ kind: 'event', channel: 'some:channel-nobody-listed', args: [payload] })
        await view.postMessage({ kind: 'event', channel: 'small:one', args: [1] })
      },
      dispose() {},
    } },
  })
  const joined: Array<{ channel?: string; args?: unknown[] }> = []
  const receive = joinParts(frame => joined.push(frame as { channel?: string; args?: unknown[] }))
  let posts = 0
  socket.on('message', raw => { posts++; receive(JSON.parse(raw.toString())) })
  socket.send(JSON.stringify({ kind: 'send', channel: 'fixture', args: [] }))
  const signal = AbortSignal.timeout(5000)
  while (joined.length < 2) await once(socket, 'message', { signal })
  assert.equal(accepted, true)
  assert.deepEqual(joined.map(frame => frame.channel), ['some:channel-nobody-listed', 'small:one'])
  assert.deepEqual(joined[0]!.args, [payload])
  assert.ok(posts > 2, 'the large frame went in parts')
  socket.close()
})

test('the socket refuses an escaped multipart payload before sending its first fragment', async t => {
  const socket = await connect(t, {
    attach(view) { return {
      async receive() {
        await view.postMessage({ kind: 'event', channel: 'fixture', args: ['"'.repeat(9 * 1024 * 1024)] })
      },
      dispose() {},
    } },
  })
  let posts = 0
  socket.on('message', () => { posts++ })
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(5000) })
  socket.send(JSON.stringify({ kind: 'send', channel: 'fixture', args: [] }))
  assert.equal((await closed)[0], 4008)
  assert.equal(posts, 0)
})

test('oversized inbound and outbound messages are bounded', async t => {
  const large = 'x'.repeat(33 * 1024 * 1024)
  let accepted: boolean | undefined
  const outbound = await connect(t, {
    attach(view) { return {
      async receive() { accepted = await view.postMessage({ kind: 'event', channel: 'fixture', args: [large] }) },
      dispose() {},
    } },
  })
  const outputClosed = once(outbound, 'close')
  outbound.send(JSON.stringify({ kind: 'send', channel: 'fixture', args: [] }))
  assert.equal((await outputClosed)[0], 4008)
  assert.equal(accepted, false)
  const socket = await connect(t, { attach() { return { async receive() { assert.fail('Oversized frame reached backend') }, dispose() {} } } })
  const closed = once(socket, 'close')
  socket.send(JSON.stringify({ kind: 'send', channel: 'fixture', args: [large.slice(0, 17 * 1024 * 1024)] }))
  assert.equal((await closed)[0], 1009)
})
