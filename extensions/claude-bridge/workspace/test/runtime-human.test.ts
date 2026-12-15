import assert from 'node:assert/strict'
import { once, EventEmitter } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { startRuntimeProcess } from './fixtures/runtime-process.js'
import { waitFrame } from './fixtures/runtime-protocol.js'

for (const human of [false, true]) test(`browser → workspace → host ${human ? 'human wait' : 'individual release'} preserves its peer`, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-human-'))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp')
  for (const directory of [home, tmp]) fs.mkdirSync(directory)
  const cleanup: Array<() => void | Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-human-'))
    fs.rmSync(root, { recursive: true, force: true })
  })
  const http = createServer((_request, response) => response.end('{}'))
  const upstream = new WebSocketServer({ server: http })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  cleanup.push(async () => {
    for (const socket of upstream.clients) socket.terminate()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  const { ready, child, exited } = await startRuntimeProcess(root, tmp, home,
    `ws://127.0.0.1:${(http.address() as { port: number }).port}`, cleanup, { mode: 'browser' })
  const login = await fetch(`${ready.origin}/auth/login`, { method: 'POST', headers: {
    Origin: ready.origin, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
  assert.equal(login.status, 200)
  const page = new WebSocket(ready.origin.replace('http:', 'ws:') + '/bridge', { headers: {
    Origin: ready.origin, Cookie: login.headers.get('set-cookie')!.split(';')[0],
  } })
  cleanup.push(() => page.terminate())
  const frames: any[] = [], events = new EventEmitter()
  page.on('message', raw => { frames.push(JSON.parse(raw.toString())); events.emit('frame') })
  await once(page, 'open')
  const send = (frame: unknown) => page.send(JSON.stringify(frame))
  const generation = 'human-route'
  const ids = Array.from({ length: 32 }, (_, index) => index + 1)
  for (const id of ids) send({ kind: 'invoke', id, generation, channel: 'read-clipboard', args: [] })
  const effects: any[] = []
  for (const id of ids) {
    const frame = await waitFrame(frames, events, frame => frame.channel === 'workspace:effect' &&
      !effects.some(effect => effect.id === frame.args[0].id), `clipboard effect ${id}`)
    effects.push(frame.args[0])
    if (!human) continue
    send({ kind: 'send', channel: 'workspace:effect-state', args: [frame.args[0].id, true] })
    await waitFrame(frames, events, frame => frame.kind === 'invoke-human-wait' && frame.id === id &&
      frame.generation === generation && frame.waiting === true, `human wait for ticket ${id}`)
  }
  if (human) {
    send({ kind: 'send', channel: 'workspace:effect-state', args: [effects[1].id, false] })
    await waitFrame(frames, events, frame => frame.kind === 'invoke-human-wait' && frame.id === 2 &&
      frame.waiting === false, 'human answer resumes machine time')
  }
  send({ kind: 'invoke-release', id: 1, generation })
  await waitFrame(frames, events, frame => frame.channel === 'workspace:effect-cancel' &&
    frame.args[0] === effects[0].id, 'release closes the owned browser dialog')
  send({ kind: 'invoke', id: 33, generation, channel: 'read-clipboard', args: [] })
  const replacement = await waitFrame(frames, events, frame => frame.channel === 'workspace:effect' &&
    !effects.some(effect => effect.id === frame.args[0].id), 'released effect frees one of 32 slots')
  send({ kind: 'send', channel: 'workspace:effect-result', args: [replacement.args[0].id, 'replacement'] })
  const replaced = await waitFrame(frames, events, frame => frame.kind === 'invoke-reply' && frame.id === 33, 'replacement reply')
  assert.equal(replaced.result, 'replacement')
  for (let index = 1; index < effects.length; index++) {
    send({ kind: 'send', channel: 'workspace:effect-result', args: [effects[index].id, `clipboard ${index}`] })
  }
  const peer = await waitFrame(frames, events, frame => frame.kind === 'invoke-reply' && frame.id === 2, 'surviving peer reply')
  assert.equal(peer.ok, true)
  assert.equal(peer.result, 'clipboard 1')
  send({ kind: 'invoke', id: 34, generation, channel: 'get-version', args: [] })
  await waitFrame(frames, events, frame => frame.kind === 'invoke-reply' && frame.id === 34, 'post-release barrier')
  assert.equal(page.readyState, WebSocket.OPEN)
  assert.equal(frames.some(frame => frame.kind === 'invoke-reply' && frame.id === 1), false)
  page.terminate()
  child.send('shutdown')
  assert.deepEqual(await exited, [0, null])
})
