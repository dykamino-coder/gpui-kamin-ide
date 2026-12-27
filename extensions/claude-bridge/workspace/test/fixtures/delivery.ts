import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { WorkspaceSessionState } from '../../src/session-state.js'
import { retryHeld } from '../../../packages/host/move-folder.js'
import { startRuntimeProcess } from './runtime-process.js'
import { waitFrame } from './runtime-protocol.js'

export const conversationId = '00000000-0000-4000-8000-000000000002'
export const tab = 'delivery-test'
export const original = { text: 'original', attachments: [{ path: '/fixture/a.txt', name: 'a.txt', ext: 'txt' }] }

// Real host storage, sockets and abrupt process death. There is no browser outbox.
export async function fixture(t: TestContext) {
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
  const record = { id: tab, cwd: root, label: '#1', conversationId, engine: 'claude', model: 'claude-haiku-5-5', effort: 'low', createdAt: new Date().toISOString() }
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
    const reattached = () => wait(f => f.channel === 'session:submission' && f.args[1].known &&
      f.args[1].known.includes('inventory-barrier'), 'inventory after reconnect')
    return { reattached, message, receipt, kill, connect, reply, send, pause, invoke, wait, conversation: resume.conversationId }
  }
  return { root, start, sent, wire,
    reconnect: (peer: WebSocket) => waitFrame(wires, events,
      frame => frame.type === 'session:resume' && wires.indexOf(frame) > wires.findIndex(w => w.peer === peer) &&
        frame.peer !== peer, 'reconnect'),
    ledger: () => JSON.parse(fs.readFileSync(path.join(storage, 'workspace-submissions.json'), 'utf8')).submissions,
    control: () => waitFrame(wires, events, f => f.action === 'steer', 'steer'),
    remove: () => state.save([{ ...record, id: 'other' }], 'other'),
    replace: () => state.save([{ ...record, conversationId: conversationId.replace(/2$/, '3') }], tab) }
}
