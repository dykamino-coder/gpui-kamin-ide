// The first opening of a chat the host holds no history of: its page is told that
// the history ended only by the server. Real host process, real sockets on both sides.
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

const CHAT = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'

test('a chat that connects as it is opened is not called empty before its history comes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-first-open-'))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp')
  fs.mkdirSync(home); fs.mkdirSync(tmp)
  const cleanup: Array<() => void | Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  })
  const http = createServer((request, response) => { request.resume(); response.end('{"ok":true}') })
  const upstream = new WebSocketServer({ server: http })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  cleanup.push(async () => {
    for (const socket of upstream.clients) socket.terminate()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  // The server answers a resume when the test says so, and the first time without a history.
  const resumes: Array<{ chat: string; say(frame: object): void }> = [], events = new EventEmitter()
  upstream.on('connection', socket => socket.on('message', raw => {
    const frame = JSON.parse(raw.toString())
    if (frame.type === 'session:end') socket.send(JSON.stringify({ type: 'session:closed', sessionId: 'first', outcome: 'success' }))
    if (frame.type !== 'session:resume') return
    resumes.push({ chat: frame.conversationId, say: value => socket.send(JSON.stringify(value)) })
    events.emit('frame')
  }))
  const resumed = async (chat: string, count: number) => {
    await waitFrame([resumes], events, all => all.filter((one: { chat: string }) => one.chat === chat).length >= count, `resume ${count} of ${chat}`)
    return resumes.filter(one => one.chat === chat)[count - 1]!
  }

  const runtime = await startRuntimeProcess(root, tmp, home, `ws://127.0.0.1:${(http.address() as AddressInfo).port}`, cleanup)
  const { origin } = runtime.ready
  const login = await fetch(origin + '/auth/login', { method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
  const page = new WebSocket(origin.replace('http:', 'ws:') + '/bridge',
    { headers: { Origin: origin, Cookie: login.headers.get('set-cookie')!.split(';')[0] } })
  cleanup.push(() => page.terminate())
  const frames: any[] = [], arrived = new EventEmitter()
  page.on('message', raw => { frames.push(JSON.parse(raw.toString())); arrived.emit('frame') })
  await once(page, 'open')
  let id = 0
  const send = (channel: string, ...args: unknown[]) => page.send(JSON.stringify({ kind: 'send', channel, args }))
  const invoke = async (channel: string, ...args: unknown[]) => {
    const requestId = ++id
    page.send(JSON.stringify({ kind: 'invoke', id: requestId, generation: 'first-open', channel, args }))
    return (await waitFrame(frames, arrived, frame => frame.kind === 'invoke-reply' && frame.id === requestId, channel)).result
  }
  const state = (tab: string, status: string, from = 0) => waitFrame(frames, arrived, frame => frames.indexOf(frame) >= from &&
    frame.channel === 'connection-state-changed' && frame.args[0] === tab && frame.args[1].status === status, `${tab} ${status}`)

  const tab = await invoke('session:resume', { cwd: root, conversationId: CHAT, engine: 'claude' })
  ;(await resumed(CHAT, 1)).say({ type: 'session:created', sessionId: 'first', engine: 'claude' })
  await state(tab, 'connected')
  await invoke('session:resume', { cwd: root, conversationId: OTHER, engine: 'claude' })
  await resumed(OTHER, 1)
  const before = frames.length
  send('tab:disconnect', tab)
  await state(tab, 'disconnected', before)

  // Selecting a manually disconnected chat must leave it offline.
  send('tab:switch', tab)
  assert.equal(await invoke('tab:get-active'), tab)
  const selected = (await invoke('tab:list')).find((row: { id: string }) => row.id === tab)
  assert.equal(selected.status, 'disconnected')
  assert.equal(selected.manuallyDisconnected, true)
  assert.equal(resumes.filter(one => one.chat === CHAT).length, 1)

  // The person reconnects and the page asks for rows before the server replies.
  const opened = frames.length
  const said = () => frames.slice(opened).filter(frame => frame.channel === 'jsonl-status' && frame.args[0] === tab).map(frame => frame.args[1])
  send('tab:reconnect', tab)
  send('jsonl:request-replay', tab)
  const server = await resumed(CHAT, 2)
  await invoke('tab:get-active') // Everything the host said to the two frames above is here.
  assert.ok(said().length, 'the page got an answer')
  assert.deepEqual(said().filter(status => status.replayComplete), [], 'the history did not end before the server was asked')
  assert.deepEqual(said().filter(status => status.historyOffline), [], 'a chat that connects is not offline')

  server.say({ type: 'session:created', sessionId: 'second', engine: 'claude' })
  server.say({ type: 'jsonl:entries', replay: true, entries: [{ type: 'user', uuid: 'row', _pos: 0, message: { role: 'user', content: 'hello' } }] })
  server.say({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  await waitFrame(frames, arrived, frame => frame.channel === 'jsonl-status' && frame.args[0] === tab && frame.args[1].replayComplete && frames.indexOf(frame) >= opened, 'the end of the history')
  const order = frames.slice(opened).filter(frame => frame.args?.[0] === tab &&
    (frame.channel === 'jsonl-entries' || (frame.channel === 'jsonl-status' && frame.args[1].replayComplete))).map(frame => frame.channel)
  assert.deepEqual(order, ['jsonl-entries', 'jsonl-status'])
})
