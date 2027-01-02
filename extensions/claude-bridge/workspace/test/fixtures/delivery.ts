import { SubmissionOutbox } from '../../../packages/browser-client/src/submission-outbox.js'
import type { DeliveryPort } from '../../../packages/host/host-delivery.js'
import { flushStateWrites } from '../../../packages/host/state-writer.js'
import { registerHooks } from 'node:module'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { WorkspaceSessionState } from '../../src/session-state.js'
import { retryHeld } from '@kamin/bridge-client/node'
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

  /** `resumes`: the chat on the screen is the one of the fixture, which asks for its session. */
  async function start({ resumes = true } = {}) {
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
    const resume: any = resumes ? await waitFrame(wires, events, f => wires.indexOf(f) >= at && f.type === 'session:resume', 'resume') : {}
    const reply = (data: object) => resume.peer.send(JSON.stringify({ type: 'session:submission', sessionId: 'session', ...data }))
    async function connect(known: string[] = [], receiptWindow = 'generation', closeReceipt = false) {
      resume.peer.send(JSON.stringify({ type: 'session:created', sessionId: 'session', sessionEndProtocol: closeReceipt ? 1 : undefined }))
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
    /** The next write of messages: waits for it to begin, and lets it end. */
    async function hold() {
      const signals: unknown[] = []
      child.on('message', m => { signals.push(m); events.emit('frame') })
      child.send('hold-ledger')
      await waitFrame(signals, events, m => m === 'ledger-armed', 'arm the held write')
      return { began: () => waitFrame(signals, events, m => m === 'ledger-held', 'held write'), end: () => { child.send('go-on') } }
    }
    const reattached = () => wait(f => f.channel === 'session:submission' && f.args[1].known &&
      f.args[1].known.includes('inventory-barrier'), 'inventory after reconnect')
    function legacy() {
      resume.peer.send(JSON.stringify({ type: 'session:created', sessionId: 'session' }))
      resume.peer.send(JSON.stringify({ type: 'session:conversation-id', conversationId: resume.conversationId }))
    }
    return { page, legacy, peer: resume.peer, frames, reattached, message, receipt, kill, connect, reply, send, pause, hold, invoke, wait, conversation: resume.conversationId }
  }
  const ledger = () => JSON.parse(fs.readFileSync(path.join(storage, 'workspace-submissions-v2.json'), 'utf8')).submissions
  return { root, start, sent, wire, wires,
    frame: (type: string, is = (_: any) => true) => waitFrame(wires, events, f => f.type === type && is(f), type),
    end: () => waitFrame(wires, events, frame => frame.type === 'session:end', 'session end'),
    async committed() {
      const deadline = AbortSignal.timeout(5000)
      while (!ledger().some((item: any) => item.receipt.committed)) {
        deadline.throwIfAborted()
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    },
    reconnect: (peer: WebSocket) => waitFrame(wires, events,
      frame => frame.type === 'session:resume' && wires.indexOf(frame) > wires.findIndex(w => w.peer === peer) &&
        frame.peer !== peer, 'reconnect'),
    ledger,
    control: () => waitFrame(wires, events, f => f.action === 'steer', 'steer'),
    remove: (next = conversationId) => state.save([{ ...record, id: 'other', conversationId: next }], 'other'),
    switchEngine: () => state.save([{ ...record, engine: 'codex' }], tab),
    replace: () => state.save([{ ...record, conversationId: conversationId.replace(/2$/, '3') }], tab) }
}

export function browser(t: TestContext, submit: (args: unknown[]) => void) {
  const data = new Map<string, string>()
  const store = {
    get length() { return data.size },
    key: (n: number) => [...data.keys()][n] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
  const box = new SubmissionOutbox({ submissionStorage: () => store }, 'ws://fixture/bridge',
    { submit, action() {}, cancel() {}, buffered: () => 0, restart() {} })
  t.after(() => box.stop())
  return box
}

export async function native(t: TestContext) {
  const alias = registerHooks({ resolve(name, context, next) {
    if (name === '@kaminide/host-compat' || name === 'vscode') {
      const file = name === 'vscode' ? '../../src/environment.ts' : '../../../packages/host/shim/host-compat.ts'
      return { url: new URL(file, import.meta.url).href, shortCircuit: true }
    }
    return next(name, context)
  } })
  // The native entry points use the extension's bundler resolution, not the workspace's NodeNext imports.
  const entry = (name: string) => import(new URL('../../../packages/host/main/' + name + '.ts', import.meta.url).href)
  const [{ fileSend }, { NativeSubmissions }] = await Promise.all([entry('sent-draft'), entry('native-submissions')])
    .finally(() => alias.deregister())
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-delivery-'))
  t.after(async () => { await flushStateWrites(); fs.rmSync(dir, { recursive: true, maxRetries: 5 }) })
  const target = { conversation: 'chat-a', engine: 'claude', cwd: '/project', session: 's1' as string | undefined }
  const deliveries: string[] = [], returns: any[] = []
  const ledger = new NativeSubmissions({
    storageDir: () => dir, config: () => ({ serverUrl: 'ws://synthetic.invalid', token: 'fixture' }),
    publish: (channel: string, ...args: unknown[]) => { ledger.observe({ kind: 'event', channel, args }) },
    chat: () => target.conversation, entries: () => [], transcriptOnDisk: async () => [],
    delivery: {
      target: id => id === 'new' ? { ...target, conversation: '' } : { ...target },
      wake() {}, rescue: () => 'new', steer() {},
      send: () => { deliveries.push(target.conversation); return true },
      restore: (tab, items, ids) => { returns.push({ tab, items, ids }); return true },
    } satisfies DeliveryPort,
  })
  ledger.bound(tab)
  const change = () => {
    target.conversation = 'chat-b'
    target.session = 's2'
    ledger.bound(tab)
    ledger.observe({ kind: 'event', channel: 'session-restarted', args: [tab, { sessionId: 's2', engine: 'claude' }] })
  }
  return { ledger, target, change, deliveries, returns, fileSend }
}

export async function switchedDraft(t: TestContext) {
  const f = await fixture(t)
  const a = await f.start()
  a.message('one')
  a.send('pty-submit-text', tab, 'second', 'two', { text: 'second', attachments: [{ path: '/fixture/b.txt', name: 'b.txt', ext: 'txt' }] })
  await a.receipt('two', 'queued')
  await a.kill()
  await f.switchEngine()
  const b = await f.start()
  const read = async () => (await b.invoke('workspace:draft:get', tab)).value
  if (!(await read()).text) await b.wait(frame => frame.channel === 'workspace:draft:state' && frame.args[0] === tab &&
    frame.args[1].value?.text, 'return after engine switch')
  assert.equal((await b.invoke('tab:list')).length, 1)
  assert.deepEqual(f.sent(), [])
  return read()
}

export async function replay(t: TestContext, switched: boolean) {
  const f = await fixture(t)
  const a = await f.start()
  await a.connect()
  const box = browser(t, args => a.send('pty-submit-text', ...args))
  const open = async () => {
    assert.ok(box.open('owner', () => {}))
    box.heard('tab:list-changed', [await a.invoke('tab:list')])
    box.heard('workspace:snapshot-end')
  }
  await open()
  box.stop()
  box.remember('pty-submit-text', [tab, 'one', 'one', original])
  await open()
  const { peer } = await f.wire('one')
  box.stop()
  a.reply({ id: 'one', state: 'read', committed: true })
  await a.receipt('one', 'read')
  for (const [engine, sessionId] of switched ? [['codex', 'session2'], ['claude', 'session3']] : []) {
    peer.send(JSON.stringify({ type: 'session:restarted', engine, sessionId, historyKept: true }))
    await a.wait(frame => frame.channel === 'session-restarted' && frame.args[1].sessionId === sessionId, 'engine switch')
    const current = (await a.invoke('tab:list')).find((x: any) => x.id === tab)
    assert.equal(current.engine, engine)
    assert.equal(current.conversationId, conversationId)
    peer.send(JSON.stringify({ type: 'session:submission', id: '', known: [], sessionId, receiptWindow: sessionId }))
  }
  const waiting: string[][] = []
  assert.ok(box.open('owner', args => waiting.push([args[0], args[2]])))
  assert.deepEqual(waiting, [[tab, 'one']])
  const cut = a.frames.length
  a.send('workspace:sync', { waiting })
  const seen = new Set()
  const channels: string[] = []
  await a.wait(frame => {
    if (a.frames.indexOf(frame) < cut || seen.has(frame)) return false
    seen.add(frame)
    for (const part of frame.kind === 'pack' ? frame.frames : [frame]) {
      channels.push(part.channel)
      box.heard(part.channel, part.args)
    }
    return channels.includes('workspace:snapshot-end')
  }, 'named snapshot')
  assert.ok(channels.includes('tab:list-changed'))
  // A fresh page may intentionally submit the same id again after its snapshot.
  // A missing answer blocks the next message in that page's outbox.
  if (!switched) {
    const before = a.frames.length
    a.message('one')
    await a.wait(frame => a.frames.indexOf(frame) >= before && frame.channel === 'session:submission' &&
      frame.args[1].id === 'one' && frame.args[1].committed, 'duplicate receipt')
  }
  a.message('two')
  await f.wire('two')
  return f.sent()
}
