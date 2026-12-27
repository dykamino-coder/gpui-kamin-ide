import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { startRuntimeProcess } from './fixtures/runtime-process.js'
import { waitFrame } from './fixtures/runtime-protocol.js'
import { loadCredentials } from '../src/credentials.js'

test('only an admitted page can read, draft and queue through a Bridge outage until explicit revocation', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-outage-'))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp')
  for (const dir of [home, tmp]) fs.mkdirSync(dir)
  const cleanup: Array<() => void | Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  let status = 503, missed = 0
  const events = new EventEmitter()
  const http = createServer((request, response) => {
    request.resume()
    if (request.url !== '/api/dashboard/tokens/resolve') return void response.end('{}')
    if (status === 503) { ++missed; events.emit('frame') }
    response.writeHead(status, { 'Content-Type': 'application/json' })
    response.end(status === 200 ? '{"id":"fixture","name":"local"}' : '{}')
  })
  const bridge = new WebSocketServer({ server: http })
  const sent: string[] = []
  bridge.on('connection', peer => peer.on('message', raw => {
    if (status !== 200) return peer.terminate()
    const frame = JSON.parse(raw.toString())
    if (frame.type === 'session:resume') {
      peer.send(JSON.stringify({ type: 'session:created', sessionId: 'fixture', engine: 'claude' }))
      peer.send(JSON.stringify({ type: 'jsonl:entries', replay: true, entries: [
        { type: 'user', uuid: 'before', _pos: 0, message: { role: 'user', content: 'old message' } },
      ] }))
      peer.send(JSON.stringify({ type: 'jsonl:status', status: 'watching', replayComplete: true }))
    }
    if (frame.type === 'session:submitText') { sent.push(frame.data); events.emit('frame') }
  }))
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  cleanup.push(async () => {
    for (const peer of bridge.clients) peer.terminate()
    bridge.close()
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  const upstream = `ws://127.0.0.1:${(http.address() as AddressInfo).port}`
  const { ready: server, child, exited } = await startRuntimeProcess(root, tmp, home, upstream, cleanup, { mode: 'recheck' })
  const login = () => fetch(`${server.origin}/auth/login`, {
    method: 'POST', headers: { Origin: server.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-workspace-token' }),
  })
  const refused = await login()
  assert.equal(refused.status, 503)
  assert.deepEqual(await refused.json(), { error: 'The KBridge server does not answer' })

  status = 200
  const cookie = (await login()).headers.get('set-cookie')!.split(';')[0]
  const connect = () => new WebSocket(server.origin.replace('http:', 'ws:') + '/bridge', { headers: { Origin: server.origin, Cookie: cookie } })
  const open = connect()
  open.once('close', () => events.emit('frame'))
  cleanup.push(() => open.terminate())
  const frames: any[] = []
  open.on('message', raw => { frames.push(JSON.parse(raw.toString())); events.emit('frame') })
  const wait = (name: string, matches: (frame: any) => boolean) => waitFrame(frames, events, matches, name)
  let id = 0
  const invoke = async (channel: string, ...args: unknown[]) => {
    open.send(JSON.stringify({ kind: 'invoke', id: ++id, generation: 'outage', channel, args }))
    const reply = await wait(channel, f => f.kind === 'invoke-reply' && f.id === id)
    assert.equal(reply.ok, true, channel)
    return reply.result
  }
  await once(open, 'open')
  const tab = await invoke('session:resume', { cwd: root, conversationId: '00000000-0000-4000-8000-000000000001' })
  await wait('initial history', f => f.channel === 'jsonl-entries')
  status = 503
  missed = 0
  for (const peer of bridge.clients) peer.terminate()
  await waitFrame([{}], events, () => missed >= 3 || open.readyState === WebSocket.CLOSED, 'repeated sign-in checks')
  assert.equal(open.readyState, WebSocket.OPEN)
  assert.equal((await fetch(`${server.origin}/auth/session`, { headers: { Cookie: cookie } })).status, 503)
  await assert.rejects(once(connect(), 'open'))

  await wait('reconnecting badge', f => f.channel === 'connection-state-changed' && f.args[1].nextRetryAt)
  open.send(JSON.stringify({ kind: 'send', channel: 'workspace:sync', args: [{ syncId: 42 }] }))
  await wait('offline history', f => f.channel === 'jsonl-entries' && f.syncId === 42 && f.args[1].some((r: any) => r.uuid === 'before'))
  const text = 'queued during outage'
  const draft = await invoke('workspace:draft:get', tab)
  assert.ok((await invoke('workspace:draft:update', tab, draft.revision, { text, attachments: [] })).accepted)
  assert.equal((await invoke('workspace:draft:get', tab)).value.text, text)
  open.send(JSON.stringify({ kind: 'send', channel: 'pty-submit-text', args: [tab, text, 'outage-send'] }))
  await wait('local receipt', f => f.channel === 'session:submission' && f.args[1].id === 'outage-send')
  assert.deepEqual(sent, [])
  status = 200
  await waitFrame([sent], events, () => sent.length > 0, 'delivery after reconnect')
  assert.deepEqual(sent, [text])
  const closed = once(open, 'close')
  status = 401
  assert.equal((await closed)[0], 4001)
  child.send('shutdown')
  assert.equal((await exited)[0], 0)
})

test('a start names what is wrong with the address', async t => {
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-names-'))
  t.after(() => fs.rmSync(storage, { recursive: true, force: true }))
  const other = createServer((_request, response) => { response.writeHead(404); response.end() })
  await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => other.close(() => resolve())))
  await assert.rejects(loadCredentials(storage, `http://127.0.0.1:${(other.address() as AddressInfo).port}`, {}), /no KBridge server at BRIDGE_SERVER_URL/)
  await assert.rejects(loadCredentials(storage, 'ftp://127.0.0.1', {}), /has to start with http/)
  await assert.rejects(loadCredentials(storage, 'http://user:secret@127.0.0.1', {}), (error: Error) => /the address alone/.test(error.message) && !error.message.includes('secret'))
})
