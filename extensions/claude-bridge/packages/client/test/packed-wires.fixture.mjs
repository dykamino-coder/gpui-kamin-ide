// Copied into the offline consumer by scripts/pack.mjs. Only the installed
// release entries, the compiled examples and Node built-ins are available.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WIRE } from '@kamin/bridge-client'
import { BridgeHttp, HttpError } from '@kamin/bridge-client/http'
import { createBrowserSocket } from '@kaminide/bridge-browser-client'
import { startChat } from './dist/browser.js'
import { runHeadless } from './dist/headless.js'

const options = { serverUrl: 'https://bridge.example', token: 'fixture', cwd: '/project' }

// Drive the actual WebSocket adapters. The peer controls only the incoming
// frames and the transport events, including a close before authentication.
function network(t) {
  const sockets = []
  const previous = globalThis.WebSocket
  t.after(() => { globalThis.WebSocket = previous })
  globalThis.WebSocket = class {
    readyState = 0
    bufferedAmount = 0
    sent = []
    constructor() { sockets.push(this) }
    open() { this.readyState = 1; this.onopen({}) }
    send(raw) { this.sent.push(JSON.parse(raw)) }
    frame(data) { this.onmessage({ data: JSON.stringify(data) }) }
    close(code = 1000, reason = '') {
      this.readyState = 3
      queueMicrotask(() => this.onclose?.({ code, reason }))
    }
  }
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return {
    open() {
      const socket = sockets.at(-1)
      socket.open()
      return socket
    },
    released(count) {
      t.mock.timers.tick(60_000)
      assert.equal(sockets.length, count, 'a terminal answer must stop retries')
      for (const socket of sockets) {
        for (const key of ['onopen', 'onmessage', 'onerror', 'onclose']) assert.equal(socket[key], null, key)
      }
    },
  }
}

for (const peer of ['legacy', 'current', 'incompatible']) {
  test(`release clients with peer: ${peer}`, async t => {
    const net = network(t)
    const incompatible = peer === 'incompatible'
    const answer = channel => WIRE[channel] + Number(incompatible)
    const view = { status() {}, row() {}, reply() {} }
    const chat = startChat(view, options)
    t.after(() => chat.close())
    const ready = chat.session.ready()
    const session = net.open()
    assert.equal(session.sent[0].type, 'session:create')
    assert.equal(session.sent[0].wire, WIRE.session)
    session.frame({ type: 'session:created', sessionId: 'one', wire: peer === 'legacy' ? undefined : answer('session') })
    if (incompatible) {
      await assert.rejects(ready, /session wire/)
      assert.equal(chat.session.state.refusal, 'wire')
      net.released(1)
    } else {
      assert.equal((await ready).sessionId, 'one')
    }
    chat.close()
    net.released(1)

    let refusal
    const workspace = createBrowserSocket({ url: 'wss://bridge.example/bridge', onWireRefused: why => { refusal = why } })
    const received = []
    workspace.onHostMessage(frame => received.push(frame))
    workspace.connect()
    const host = net.open()
    workspace.postMessage({ kind: 'send', channel: 'workspace:sync', args: [] })
    assert.equal(host.sent[0].wire, WIRE.workspace)
    if (peer !== 'legacy') host.frame({ kind: 'event', channel: 'workspace:wire', args: [answer('workspace')] })
    if (incompatible) {
      assert.equal(refusal?.channel, 'workspace')
      assert.equal(refusal.theirs, answer('workspace'))
      net.released(2)
    } else {
      host.frame({ kind: 'event', channel: 'tab:switched', args: ['active'] })
      assert.deepEqual(received.at(-1).args, ['active'])
      assert.equal(refusal, undefined)
    }
    workspace.dispose()
    net.released(2)

    const http = new BridgeHttp(options.serverUrl, undefined, {
      fetch: async (url, request) => {
        assert.equal(new URL(url).pathname, '/api/dashboard/tokens/resolve')
        assert.equal(request.headers['X-Bridge-Wire'], String(WIRE.http))
        const headers = peer === 'legacy' ? {} : { 'X-Bridge-Wire': String(answer('http')) }
        return Response.json({ id: 'owner' }, { headers })
      },
    })
    const owner = http.resolveToken(options.token)
    if (incompatible) await assert.rejects(owner, e => e instanceof HttpError && e.reason === 'wire' && e.body.channel === 'http')
    else assert.deepEqual(await owner, { id: 'owner' })
  })
}

test('a revoked sign-in ends both sockets and the dashboard lookup', async t => {
  const net = network(t)
  const run = runHeadless({ ...options, messages: [] })
  net.open().close(4001, 'Invalid token')
  await assert.rejects(run, /token/i)
  net.released(1)
  const states = []
  const workspace = createBrowserSocket({ url: 'wss://bridge.example/bridge', onState: state => states.push(state) })
  workspace.connect()
  net.open().close(4001, 'Invalid token')
  await Promise.resolve()
  assert.equal(states.at(-1), 'authentication-required')
  net.released(2)
  workspace.dispose()
  let requests = 0
  const http = new BridgeHttp(options.serverUrl, undefined, {
    fetch: async () => { requests++; return Response.json({}, { status: 401 }) },
  })
  assert.equal(await http.resolveToken(options.token), null)
  assert.equal(requests, 1)
})
