import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { WebSocket } from 'ws'
import { joinParts } from '@kamin/bridge-contracts/message-parts'
import { WIRE, readWireRefusal } from '@kamin/bridge-contracts/wire-versions'
import { WorkspaceAuth } from '../src/auth.js'
import { startWorkspaceServer } from '../src/server.js'
import type { ClientFrame } from '../src/protocol.js'

// The workspace socket's wire: the page's first command names it, the host answers with the agreed one.
async function connect(t: TestContext, received: ClientFrame[]) {
  const server = await startWorkspaceServer({
    auth: new WorkspaceAuth('test-token', async () => ({ id: 'a' })), port: 0,
    backend: { attach() { return { async receive(frame) { received.push(frame) }, dispose() {} } } },
  })
  t.after(() => server.close())
  const login = await fetch(`${server.origin}/auth/login`, {
    method: 'POST', headers: { Origin: server.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'test-token' }),
  })
  const socket = new WebSocket(server.origin.replace('http:', 'ws:') + '/bridge', {
    headers: { Origin: server.origin, Cookie: login.headers.get('set-cookie')!.split(';')[0] },
  })
  const frames: { kind: string; channel?: string; args?: unknown[] }[] = []
  const accept = joinParts(frame => { frames.push(frame as typeof frames[number]) }, () => {}, 'socket')
  socket.on('message', raw => accept(JSON.parse(raw.toString())))
  await once(socket, 'open')
  return { socket, frames }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 50))

test('a page naming its wire is answered with the agreed one; a 1.0.182 page (none) is served unanswered', async t => {
  for (const wire of [undefined, WIRE.workspace, WIRE.workspace + 1]) {
    const received: ClientFrame[] = []
    const { socket, frames } = await connect(t, received)
    socket.send(JSON.stringify({ kind: 'send', channel: 'fixture', args: [], ...(wire === undefined ? {} : { wire }) }))
    socket.send(JSON.stringify({ kind: 'send', channel: 'fixture', args: [] }))
    await settle()
    assert.deepEqual(frames.filter(f => f.channel === 'workspace:wire'),
      wire === undefined ? [] : [{ kind: 'event', channel: 'workspace:wire', args: [WIRE.workspace], pings: true }])
    assert.equal(received.length, 2)
    socket.close()
  }
})

test('a page that asks whether the host answers hears it at once, and nothing runs for it', async t => {
  const received: ClientFrame[] = []
  const { socket, frames } = await connect(t, received)
  socket.send(JSON.stringify({ kind: 'send', channel: 'fixture', args: [], wire: WIRE.workspace }))
  socket.send(JSON.stringify({ kind: 'send', channel: 'workspace:ping', args: [] }))
  await settle()
  assert.deepEqual(frames.filter(f => f.channel === 'workspace:pong'), [{ kind: 'event', channel: 'workspace:pong', args: [] }])
  assert.equal(received.length, 1)
  socket.close()
})

test('a page wire the host cannot read is refused, typed and readable, and its command never runs', async t => {
  const received: ClientFrame[] = []
  const { socket, frames } = await connect(t, received)
  const closed = once(socket, 'close')
  socket.send(JSON.stringify({ kind: 'invoke', id: 1, generation: 'g', channel: 'fixture', args: [], wire: 0 }))
  const [code] = await closed
  assert.equal(code, 4002)
  assert.equal(received.length, 0)
  const refusal = readWireRefusal(frames.find(f => f.channel === 'workspace:wire-refused')?.args?.[0])
  assert.equal(refusal?.channel, 'workspace')
  assert.match(refusal!.message, /workspace wire .* Update the older side/)
})
