import assert from 'node:assert/strict'
import { once, EventEmitter } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { WorkspaceSessionState } from '../src/session-state.js'
import { startRuntimeProcess } from './fixtures/runtime-process.js'
import { waitFrame } from './fixtures/runtime-protocol.js'

test('every workspace document receives recovery counts from disk and runtime failures', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-runtime-recovery-')))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp'), storage = path.join(root, 'storage')
  for (const directory of [home, tmp, storage]) fs.mkdirSync(directory)
  const cleanup: Array<() => void | Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-runtime-recovery-'))
    fs.rmSync(root, { recursive: true, force: true })
  })
  const http = createServer((request, response) => { request.resume(); response.end('{}') })
  const upstream = new WebSocketServer({ server: http })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const upstreamUrl = `ws://127.0.0.1:${(http.address() as { port: number }).port}`
  upstream.on('connection', socket => socket.on('message', raw => {
    const frame = JSON.parse(raw.toString())
    if (['session:create', 'session:resume'].includes(frame.type)) socket.send(JSON.stringify({ type: 'session:created', sessionId: 'fixture-session' }))
  }))
  cleanup.push(async () => {
    for (const socket of upstream.clients) socket.terminate()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  // 'Not an engine' is no engine id at all; a well-formed id the server may not
  // register is restored and left to the server (W36).
  const tabs = ['claude', 'codex', 'antigravity', 'Not an engine', 'claude'].map((engine, i) => ({
    id: `restored-${i}`, engine, cwd: i === 4 ? path.join(root, 'missing') : root,
    label: `#${i + 1}`, createdAt: '2026-12-04T00:00:00Z',
  }))
  const store = new WorkspaceSessionState(storage, root, upstreamUrl, 'synthetic-workspace-token')
  store.save(tabs, tabs[0].id)
  const file = path.join(storage, 'workspace-sessions.json')
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...disk, tabs: [...tabs, { ...tabs[1], id: 'bad-shape', cwd: 42 }, tabs[0]] }))
  const { child, exited, ready } = await startRuntimeProcess(root, tmp, home, upstreamUrl, cleanup)
  const login = await fetch(`${ready.origin}/auth/login`, { method: 'POST', headers: { Origin: ready.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  for (let document = 0; document < 2; document++) {
    const socket = new WebSocket(ready.origin.replace('http:', 'ws:') + '/bridge', { headers: { Origin: ready.origin, Cookie: cookie } })
    cleanup.push(() => socket.terminate())
    const frames: any[] = [], events = new EventEmitter()
    socket.on('message', raw => { frames.push(JSON.parse(raw.toString())); events.emit('frame') })
    await once(socket, 'open')
    socket.send(JSON.stringify({ kind: 'send', channel: 'workspace:sync', args: [] }))
    const snapshot = await waitFrame(frames, events, frame => frame.channel === 'workspace:snapshot-start')
    assert.deepEqual(snapshot.args[0].map((tab: any) => tab.id), tabs.slice(0, 3).map(tab => tab.id))
    assert.equal(snapshot.args[2].skipped, 4)
    assert.equal(snapshot.args[2].reasons['invalid session record'], 1)
    assert.equal(snapshot.args[2].reasons['duplicate ID'], 1)
    assert.equal(snapshot.args[2].reasons['Unavailable session engine'], 1)
    assert.match(Object.keys(snapshot.args[2].reasons).join('\n'), /missing/i)
    socket.terminate()
  }
  child.send('shutdown')
  const [code] = await Promise.race([exited, new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error('Runtime recovery fixture did not exit')), 10000)
    timer.unref()
    exited.finally(() => clearTimeout(timer))
  })])
  assert.equal(code, 0)
})
