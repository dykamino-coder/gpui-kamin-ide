import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { createBrowserSocket, type BridgeSocketOptions } from '@kamin/bridge-browser-client/socket'
import { WorkspaceSessionState } from '../src/session-state.js'
import { startRuntimeProcess } from './fixtures/runtime-process.js'
import { waitFrame } from './fixtures/runtime-protocol.js'

async function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-page-delivery-'))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp')
  fs.mkdirSync(home)
  fs.mkdirSync(tmp)
  const cleanup: Array<() => void | Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    assert.equal(path.dirname(root), os.tmpdir())
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const http = createServer((req, res) => { req.resume(); res.end('{"ok":true}') })
  const upstream = new WebSocketServer({ server: http })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const upstreamUrl = 'ws://127.0.0.1:' + (http.address() as { port: number }).port
  const sent: any[] = [], events = new EventEmitter(), controls: any[] = [], returned: any[] = []
  upstream.on('connection', socket => socket.on('message', raw => {
    const frame = JSON.parse(raw.toString())
    if (['session:interrupt', 'session:submission-action'].includes(frame.type)) { controls.push(frame); events.emit('frame') }
    if (frame.type === 'session:create' || frame.type === 'session:resume')
      socket.send(JSON.stringify({ type: 'session:created', sessionId: 'fixture-session' }))
    if (frame.type === 'session:submitText') { sent.push(frame); events.emit('frame') }
  }))
  cleanup.push(async () => {
    for (const socket of upstream.clients) socket.terminate()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  const disk = new Map<string, string>()
  const storage = {
    get length() { return disk.size },
    key: (index: number) => [...disk.keys()][index] ?? null,
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => { disk.set(key, value) },
    removeItem: (key: string) => { disk.delete(key) },
  }
  const posts: string[] = []
  let runtime = await startRuntimeProcess(root, tmp, home, upstreamUrl, cleanup)
  const endpoint = runtime.ready.origin.replace('http:', 'ws:') + '/bridge'
  async function restart(replace = false) {
    runtime.child.send('shutdown')
    await runtime.exited
    if (replace) {
      const state = new WorkspaceSessionState(path.join(root, 'storage'), root, upstreamUrl, 'synthetic-workspace-token')
      await state.save([{ id: tab, cwd: root, engine: 'claude', label: '#1', createdAt: new Date().toISOString(),
        conversationId: '00000000-0000-4000-8000-000000000003' }], tab)
    }
    runtime = await startRuntimeProcess(root, tmp, home, upstreamUrl, cleanup)
  }
  async function open() {
    const { ready } = runtime
    const login = await fetch(ready.origin + '/auth/login', { method: 'POST',
      headers: { Origin: ready.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
    const headers = { Origin: ready.origin, Cookie: login.headers.get('set-cookie')!.split(';')[0] }
    const frames: any[] = [], received = new EventEmitter()
    let drop = false
    let readyPage!: () => void
    const connected = new Promise<void>(resolve => { readyPage = resolve })
    const options = {
      url: endpoint,
      submissionStorage: () => storage, receiptTimeoutMs: 1500,
      async returnSubmission(args: unknown[]) { returned.push(args); events.emit('frame') },
      async hasSubmission(tab: string, id: string) {
        page.postMessage({ kind: 'invoke', id: 8, generation: 'page', channel: 'submission:draft', args: [tab, id] })
        const reply = await waitFrame(frames, received, f => f.kind === 'invoke-reply' && f.id === 8, 'ordered draft lookup')
        assert.ok(reply.ok)
        return reply.result !== null
      },
      onState(state: string) { if (state === 'connected') readyPage() },
      createSocket() {
        // Stable public address, fresh loopback port behind it on each boot.
        const socket = new WebSocket(ready.origin.replace('http:', 'ws:') + '/bridge', { headers })
        const send = socket.send.bind(socket)
        socket.send = ((text: string) => {
          const f = JSON.parse(text)
          if (f.channel === 'pty-submit-text') {
            posts.push(f.args[2])
            if (drop) { drop = false; return }
          }
          send(text)
        }) as typeof socket.send
        return socket
      },
    }
    const page = createBrowserSocket(options as unknown as BridgeSocketOptions)
    cleanup.push(() => page.dispose())
    page.onHostMessage((frame: any) => {
      frames.push(frame)
      received.emit('frame')
      if (frame.channel === 'bridge:reconnected') page.postMessage({ kind: 'send', channel: 'workspace:sync', args: [] })
    })
    page.connect()
    await connected
    page.postMessage({ kind: 'send', channel: 'workspace:sync', args: [] })
    await waitFrame(frames, received, f => f.channel === 'workspace:snapshot-end', 'full page snapshot')
    return { page, lose: () => { drop = true }, wait: (f: (value: any) => boolean) => waitFrame(frames, received, f, 'page reply'),
      ack: (id: string) => waitFrame(frames, received, f => f.channel === 'session:submission' && f.args[1].id === id, id) }
  }
  const view = await open()
  view.page.postMessage({ kind: 'invoke', id: 1, generation: 'page', channel: 'session:resume',
    args: [{ cwd: root, engine: 'claude', conversationId: '00000000-0000-4000-8000-000000000001' }] })
  const tab = (await view.wait(f => f.kind === 'invoke-reply' && f.id === 1)).result
  await view.wait(f => f.channel === 'connection-state-changed' && f.args[0] === tab && f.args[1].status === 'connected')
  const original = { text: 'first', attachments: [{ path: path.join(root, 'file.txt'), name: 'file.txt', ext: 'txt' }] }
  const send = (target: typeof view, id: string) => target.page.postMessage({ kind: 'send', channel: 'pty-submit-text',
    args: id === 'first' ? [tab, id + '\n' + original.attachments[0].path, id, original] : [tab, id, id] })
  const delivered = (id: string) => waitFrame(sent, events, f => f.submissionId === id, id)
  return { view, tab, send, delivered, disk, storage, posts, sent, open, restart, upstream, controls, returned, events }
}

test('page backlog cannot follow a tab into another conversation', async t => {
  const f = await fixture(t)
  f.view.page.suspend()
  f.send(f.view, 'first')
  f.view.page.dispose()
  await f.restart(true)
  const page = await f.open()
  f.send(page, 'two')
  await f.delivered('two')
  assert.deepEqual(f.sent.map(frame => frame.submissionId), ['two'])
  const args = await waitFrame(f.returned, f.events, args => args[2] === 'first', 'orphaned draft')
  assert.equal(args[3].attachments[0].name, 'file.txt')
})

test('Escape after a lost frame sends only its cancellation to a reconnected workspace', async t => {
  const f = await fixture(t)
  f.view.lose()
  f.send(f.view, 'first')
  f.view.page.suspend()
  f.view.page.postMessage({ kind: 'send', channel: 'session:escape', args: [f.tab, []] })
  f.view.page.dispose()
  const next = await f.open()
  await waitFrame(f.controls, f.events, frame => frame.id === 'first' && frame.action === 'cancel', 'targeted cancellation')
  const original = await waitFrame(f.returned, f.events, args => args[2] === 'first', 'local draft')
  assert.equal(original[3].attachments[0].name, 'file.txt')
  f.send(next, 'later')
  await f.delivered('later')
  assert.deepEqual(f.posts, ['first', 'later'])
  assert.deepEqual(f.sent.map(frame => frame.submissionId), ['later'])
  assert.ok(!f.controls.some(frame => frame.type === 'session:interrupt'))
})

test('a page recovers unconfirmed sends across socket loss and reload, once in order', async t => {
  const f = await fixture(t)
  const { disk, sent, posts, open, delivered, storage } = f
  let view = f.view
  const submit = (id: string) => f.send(view, id)
  view.page.suspend()
  submit('first')
  submit('second')
  assert.ok([...disk.values()].some(value => value.includes('file.txt')))
  view.page.dispose()
  view = await open()
  await view.ack('second')
  await delivered('second')
  assert.deepEqual(sent.map(f => f.submissionId), ['first', 'second'])
  assert.ok(JSON.stringify(sent[0]).includes('file.txt'))
  assert.equal(disk.size, 0)
  view.lose()
  submit('before-frame')
  view.page.dispose()
  view = await open()
  await view.ack('before-frame')
  submit('before-receipt')
  view.page.dispose()
  await delivered('before-receipt')
  view = await open()
  await view.ack('before-receipt')
  assert.equal(disk.size, 0)
  const before = posts.length
  view.page.dispose()
  view = await open()
  view.lose()
  submit('silent')
  await view.ack('silent')
  await delivered('silent')
  assert.ok(posts.length >= before + 2)
  assert.ok(posts.slice(before).every(id => id === 'silent'))
  assert.deepEqual(sent.map(f => f.submissionId), ['first', 'second', 'before-frame', 'before-receipt', 'silent'])
  assert.equal(disk.size, 0)
  view.page.suspend()
  submit('resume')
  view.page.resume()
  await view.ack('resume')
  await delivered('resume')
  assert.equal(disk.size, 0)
  assert.equal(sent.filter(f => f.submissionId === 'resume').length, 1)
  storage.setItem = () => { throw new Error('Quota') }
  view.lose()
  submit('full')
  view.page.suspend()
  view.page.resume()
  await view.ack('full')
  await delivered('full')
  assert.equal(sent.filter(f => f.submissionId === 'full').length, 1)
})

test('a host restart after acceptance but before the page hears the receipt keeps the duplicate barrier', async t => {
  const f = await fixture(t)
  f.send(f.view, 'restart')
  f.view.page.dispose()
  await f.delivered('restart')
  assert.equal(f.disk.size, 1)
  await f.restart()
  const next = await f.open()
  const outcome = await next.ack('restart')
  assert.equal(outcome.args[1].state, 'uncertain')
  assert.equal(f.disk.size, 0)
  assert.equal(f.sent.length, 1)
  // The restored host may still be checking its transcript at snapshot-end.
  assert.ok(f.posts.every(id => id === 'restart'))
})

test('two documents reopening the same pending chat share one delivery', async t => {
  const f = await fixture(t)
  f.view.page.suspend()
  f.send(f.view, 'shared')
  const [a, b] = await Promise.all([f.open(), f.open()])
  await Promise.all([a.ack('shared'), b.ack('shared'), f.delivered('shared')])
  f.view.page.resume()
  await f.view.ack('shared')
  f.send(a, 'after')
  await f.delivered('after')
  assert.deepEqual(f.sent.map(frame => frame.submissionId), ['shared', 'after'])
  await a.ack('after')
  assert.equal(f.disk.size, 0)
})

test('a replay after the server has answered reconciles even a completed receipt', async t => {
  const f = await fixture(t)
  f.send(f.view, 'answered')
  const pending = [...f.disk]
  await f.delivered('answered')
  for (const peer of f.upstream.clients) peer.send(JSON.stringify({
    type: 'session:submission', sessionId: 'fixture-session', id: 'answered', state: 'read',
    text: 'answered', committed: true, localResponse: 'done',
  }))
  await f.view.wait(frame => frame.channel === 'session:submission' && frame.args[1].state === 'read')
  f.view.page.dispose()
  assert.equal(pending.length, 1)
  for (const [key, value] of pending) f.disk.set(key, value)
  const next = await f.open()
  assert.equal((await next.ack('answered')).args[1].state, 'read')
  assert.equal(f.disk.size, 0)
  assert.deepEqual(f.posts, ['answered'])
  assert.equal(f.sent.length, 1)
})
