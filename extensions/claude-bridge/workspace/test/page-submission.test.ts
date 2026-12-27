import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { createBrowserSocket, type BridgeSocketOptions } from '@kamin/bridge-browser-client/socket'
import { startRuntimeProcess } from './fixtures/runtime-process.js'
import { waitFrame } from './fixtures/runtime-protocol.js'

test('a page recovers unconfirmed sends across socket loss and reload, once in order', async t => {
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
  const sent: any[] = [], events = new EventEmitter()
  upstream.on('connection', socket => socket.on('message', raw => {
    const frame = JSON.parse(raw.toString())
    if (frame.type === 'session:create' || frame.type === 'session:resume')
      socket.send(JSON.stringify({ type: 'session:created', sessionId: 'fixture-session' }))
    if (frame.type === 'session:submitText') { sent.push(frame); events.emit('frame') }
  }))
  cleanup.push(async () => {
    for (const socket of upstream.clients) socket.terminate()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  const { ready } = await startRuntimeProcess(root, tmp, home, upstreamUrl, cleanup)
  const login = await fetch(ready.origin + '/auth/login', { method: 'POST',
    headers: { Origin: ready.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
  const headers = { Origin: ready.origin, Cookie: login.headers.get('set-cookie')!.split(';')[0] }
  const disk = new Map<string, string>()
  const storage = {
    get length() { return disk.size },
    key: (index: number) => [...disk.keys()][index] ?? null,
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => { disk.set(key, value) },
    removeItem: (key: string) => { disk.delete(key) },
  }
  const posts: string[] = []
  async function open() {
    const frames: any[] = [], received = new EventEmitter()
    let drop = false
    let readyPage!: () => void
    const connected = new Promise<void>(resolve => { readyPage = resolve })
    const options = {
      url: ready.origin.replace('http:', 'ws:') + '/bridge',
      submissionStorage: () => storage, receiptTimeoutMs: 1500,
      onState(state: string) { if (state === 'connected') readyPage() },
      createSocket(url: string) {
        const socket = new WebSocket(url, { headers })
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
    return { page, lose: () => { drop = true }, wait: (f: (value: any) => boolean) => waitFrame(frames, received, f, 'page reply'),
      ack: (id: string) => waitFrame(frames, received, f => f.channel === 'session:submission' && f.args[1].id === id, id) }
  }
  let view = await open()
  view.page.postMessage({ kind: 'invoke', id: 1, generation: 'page', channel: 'tab:create', args: [{ cwd: root, engine: 'claude' }] })
  const tab = (await view.wait(f => f.kind === 'invoke-reply' && f.id === 1)).result
  await view.wait(f => f.channel === 'connection-state-changed' && f.args[0] === tab && f.args[1].status === 'connected')
  const original = { text: 'first', attachments: [{ path: path.join(root, 'file.txt'), name: 'file.txt', ext: 'txt' }] }
  const submit = (id: string) => view.page.postMessage({ kind: 'send', channel: 'pty-submit-text',
    args: id === 'first' ? [tab, id + '\n' + original.attachments[0].path, id, original] : [tab, id, id] })
  const delivered = (id: string) => waitFrame(sent, events, f => f.submissionId === id, id)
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
  assert.throws(() => submit('full'), /Free storage/)
  assert.ok(!posts.includes('full'))
})
