import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { WorkspaceSessionState } from '../src/session-state.js'
import { retryHeld } from '../../packages/host/move-folder.js'
import { startRuntimeProcess } from './fixtures/runtime-process.js'
import { waitFrame } from './fixtures/runtime-protocol.js'

const conversationId = '00000000-0000-4000-8000-000000000002'
const tab = 'delivery-test'
const original = { text: 'original', attachments: [{ path: '/fixture/a.txt', name: 'a.txt', ext: 'txt' }] }

// Real host storage, sockets and abrupt process death. There is no browser outbox.
async function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-')))
  const tmp = path.join(root, 'tmp'), home = path.join(root, 'home'), storage = path.join(root, 'storage')
  for (const dir of [tmp, home, storage]) fs.mkdirSync(dir)
  const cleanup: Array<() => void | Promise<void>> = []
  const http = createServer((req, res) => { req.resume(); res.end('{}') })
  const server = new WebSocketServer({ server: http })
  t.after(async () => {
    // A failed child startup must not leave a listening test server behind.
    for (const peer of server.clients) peer.terminate()
    server.close()
    http.closeAllConnections()
    http.close()
    for (const close of cleanup.reverse()) await close()
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    await retryHeld(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }))
  })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const url = 'ws://127.0.0.1:' + (http.address() as { port: number }).port
  const token = 'synthetic-workspace-token'
  const state = new WorkspaceSessionState(storage, root, url, token)
  const record = { id: tab, cwd: root, label: '#1', conversationId, engine: 'claude', createdAt: new Date().toISOString() }
  await state.save([record], tab)
  const events = new EventEmitter()
  const wires: any[] = []
  server.on('connection', peer => peer.on('message', raw => {
    wires.push({ ...JSON.parse(raw.toString()), peer })
    events.emit('frame')
  }))
  const sent = () => wires.filter(f => f.type === 'session:submitText').map(f => f.submissionId)
  const wire = (id: string) => waitFrame(wires, events, f => f.submissionId === id, 'upstream ' + id)

  async function start() {
    const at = wires.length
    const { ready, child, exited } = await startRuntimeProcess(root, tmp, home, url, cleanup)
      .catch(error => { throw new Error('Host startup failed before readiness', { cause: error }) })
    const kill = async () => { child.kill('SIGKILL'); await exited }
    cleanup.push(async () => { if (child.exitCode === null && child.signalCode === null) await kill() })
    const { origin } = ready
    const login = await fetch(origin + '/auth/login', { method: 'POST', body: JSON.stringify({ token }),
      headers: { Origin: origin, 'Content-Type': 'application/json' } })
    const page = new WebSocket(origin.replace('http:', 'ws:') + '/bridge', {
      headers: { Origin: origin, Cookie: login.headers.get('set-cookie')!.split(';')[0] },
    })
    cleanup.push(() => page.terminate())
    const frames: any[] = []
    const wait = (predicate: (f: any) => boolean, label: string) => waitFrame(frames, events, predicate, label)
    page.on('message', raw => { frames.push(JSON.parse(raw.toString())); events.emit('frame') })
    await once(page, 'open')
    const send = (channel: string, ...args: unknown[]) => page.send(JSON.stringify({ kind: 'send', channel, args }))
    send('workspace:sync')
    await wait(f => f.channel === 'workspace:snapshot-end', 'snapshot')
    let seq = 0
    const invoke = async (channel: string, ...args: unknown[]) => {
      const id = ++seq
      page.send(JSON.stringify({ kind: 'invoke', channel, args, id, generation: 'delivery' }))
      return (await wait(f => f.kind === 'invoke-reply' && f.id === id, channel)).result
    }
    const message = (id: string) => send('pty-submit-text', tab, id, id, id === 'one' ? original : undefined)
    const receipt = (id: string, state: string) => wait(f => f.channel === 'session:submission' &&
      f.args[1].id === id && f.args[1].state === state, id + ' ' + state)
    const resume = await waitFrame(wires, events, f => wires.indexOf(f) >= at && f.type === 'session:resume', 'resume')
    const reply = (data: object) => resume.peer.send(JSON.stringify({ type: 'session:submission', sessionId: 'session', ...data }))
    async function connect(known: string[] = [], receiptWindow = 'generation') {
      resume.peer.send(JSON.stringify({ type: 'session:created', sessionId: 'session' }))
      reply({ id: '', capable: true, receiptWindow })
      reply({ id: '', known, receiptWindow })
      await wait(f => f.channel === 'session:submission' && f.args[1].known, 'inventory')
    }
    async function pause(pauseAfter: 'draft' | 'ledger', count = 1) {
      const signals: unknown[] = []
      child.on('message', m => { signals.push(m); events.emit('frame') })
      child.send({ pauseAfter, count })
      await waitFrame(signals, events, m => m === 'armed', 'arm disk barrier')
      return () => waitFrame(signals, events, m => m === 'saved', 'disk barrier')
    }
    return { message, receipt, kill, connect, reply, send, pause, invoke, wait, conversation: resume.conversationId }
  }
  return { start, sent, wire, control: () => waitFrame(wires, events, f => f.action === 'steer', 'steer'),
    remove: () => state.save([{ ...record, id: 'other' }], 'other'),
    replace: () => state.save([{ ...record, conversationId: conversationId.replace(/2$/, '3') }], tab) }
}

test('kill after the first journal write, then restart twice offline and deliver in order', async t => {
  const f = await fixture(t)
  const a = await f.start()
  const saved = await a.pause('ledger')
  a.message('one')
  await saved()
  await a.kill()
  const b = await f.start()
  await b.receipt('one', 'queued')
  b.send('submission-action', tab, 'one', 'steer')
  b.message('two')
  await b.receipt('two', 'queued')
  await b.kill()
  const c = await f.start()
  assert.equal(c.conversation, conversationId)
  await c.connect()
  await f.wire('two')
  assert.deepEqual((await f.wire('one')).submissionContext.original, original)
  assert.equal((await f.control()).id, 'one')
  assert.deepEqual(f.sent(), ['one', 'two'])
})

for (const changed of [false, true]) test('kill after attempt barrier, window ' + (changed ? 'lost' : 'retained'), async t => {
  const f = await fixture(t)
  const a = await f.start()
  await a.connect()
  const saved = await a.pause('ledger', 2)
  a.message('one')
  await saved()
  await a.kill()
  assert.deepEqual(f.sent(), [])
  const b = await f.start()
  await b.connect([], changed ? 'replacement' : 'generation')
  if (changed) {
    await b.receipt('one', 'uncertain')
    assert.deepEqual(await b.invoke('submission:draft', tab, 'one'), original)
  }
  b.message('two')
  await f.wire('two')
  assert.deepEqual(f.sent(), changed ? ['two'] : ['one', 'two'])
})

for (const checkpoint of ['socket', 'receipt', 'committed']) test('kill after ' + checkpoint + ' never repeats an accepted id', async t => {
  const f = await fixture(t)
  const a = await f.start()
  await a.connect()
  a.message('one')
  await f.wire('one')
  if (checkpoint !== 'socket') {
    const saved = checkpoint === 'committed' && await a.pause('ledger')
    a.reply({ id: 'one', state: 'read', committed: true })
    await a.receipt('one', 'read')
    if (saved) await saved()
  }
  await a.kill()
  const b = await f.start()
  await b.connect(['one'])
  b.reply({ id: 'one', state: 'read', committed: true, snapshot: true })
  await b.receipt('one', 'read')
  b.message('one')
  b.message('two')
  await f.wire('two')
  assert.deepEqual(f.sent(), ['one', 'two'])
})

for (const action of ['cancel', 'escape', 'replace']) test('restore before reconnect: ' + action, async t => {
  const f = await fixture(t)
  const a = await f.start()
  a.message('one')
  await a.receipt('one', 'queued')
  await a.kill()
  if (action === 'replace') await f.replace()
  let b = await f.start()
  if (action !== 'replace') {
    const saved = await b.pause('draft')
    if (action === 'cancel') b.send('submission-action', tab, 'one', 'cancel')
    else b.send('session:escape', tab, [])
    await saved()
    await b.kill()
    b = await f.start()
  }
  await b.connect()
  b.message('two')
  await f.wire('two')
  assert.deepEqual(f.sent(), ['two'])
  assert.deepEqual((await b.invoke('workspace:draft:get', tab)).value, original)
})

for (const closed of ['live', 'before restart']) test('rescue the draft of a chat closed ' + closed, async t => {
  const f = await fixture(t)
  let host = await f.start()
  host.message('one')
  await host.receipt('one', 'queued')
  if (closed === 'live') {
    host.send('tab:close', tab)
    await host.wait(frame => frame.channel === 'workspace:draft:state' && frame.args[1].value?.text === original.text, 'rescue')
  } else {
    await host.kill()
    await f.remove()
    host = await f.start()
  }
  const tabs = await host.invoke('tab:list')
  const rescued = tabs.find((row: any) => row.id !== 'other' && row.id !== tab && !row.conversationId)
  assert.ok(rescued)
  // Membership is visible before the journal and draft writes complete.
  // As in connectWorkspaceDrafts, accept the initial read or the later event.
  const initial = await host.invoke('workspace:draft:get', rescued.id)
  if (!initial.revision) await host.wait(frame =>
    frame.channel === 'workspace:draft:state' && frame.args[0] === rescued.id && frame.args[1].revision > 0, 'returned draft')
  assert.deepEqual((await host.invoke('workspace:draft:get', rescued.id)).value, original)
  assert.deepEqual(f.sent(), [])
})
