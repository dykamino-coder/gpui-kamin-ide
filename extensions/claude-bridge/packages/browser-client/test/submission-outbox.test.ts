import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { WIRE } from '@kamin/bridge-client/protocol'
import { createBrowserSocket, type BridgeSocketLike } from '../src/socket'

function page(t: TestContext, disk = new Map<string, string>(), denied = false) {
  const sent: any[] = [], returned: any[] = [], states: string[] = [], notices: string[] = []
  const sockets: BridgeSocketLike[] = []
  const storage = {
    get length() { return disk.size },
    key: (index: number) => [...disk.keys()][index] ?? null,
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => { disk.set(key, value) },
    removeItem: (key: string) => { disk.delete(key) },
  }
  let buffered = 0
  const api = createBrowserSocket({
    url: 'ws://localhost/bridge',
    submissionStorage() {
      if (denied) throw new Error('Storage disabled')
      return storage
    },
    async returnSubmission(args, orphan, cwd, _order, selection) {
      returned.push(cwd ? [args, orphan, cwd, selection] : [args, orphan])
    },
    cancelNotice(_tab: string, message: string) { notices.push(message) },
    onState: state => states.push(state),
    createSocket() {
      const socket = {
        readyState: 1, get bufferedAmount() { return buffered },
        send(value: string) {
          const frame = JSON.parse(value)
          if (!frame.submissionOwner) sent.push(frame.args)
        },
        close() {},
      } as unknown as BridgeSocketLike
      sockets.push(socket)
      return socket
    },
  })
  t.after(() => api.dispose())
  api.connect()
  const frame = (channel: string, args: unknown[], owner?: string) =>
    (sockets.at(-1) as any).onmessage({ data: JSON.stringify({ kind: 'event', channel, args, owner }) })
  function open(owner = 'alice', tabs = ['tab']) {
    const socket = sockets.at(-1) as any
    socket.onopen()
    frame('workspace:wire', [WIRE.workspace], owner)
    if (!socket.onmessage) return
    frame('workspace:snapshot-start', [])
    frame('tab:list-changed', [tabs.map(id => ({ id }))])
    frame('workspace:snapshot-end', [])
  }
  return { open, api, sent, returned, disk, states, sockets, frame, notices,
    escape() { api.postMessage({ kind: 'send', channel: 'session:escape', args: ['tab', []] }) },
    buffer(n: number) { buffered = n },
    send(id: string) { api.postMessage({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'text', id] }) },
    act(id: string, action: string) { api.postMessage({ kind: 'send', channel: 'submission-action', args: ['tab', id, action] }) },
    ack(id: string) { frame('session:submission', ['tab', { id, state: 'queued' }]) },
  }
}

test('an upload taking multiple timeouts stays connected until both directions go silent', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const p = page(t)
  p.open()
  p.buffer(5_000_000)
  p.send('big')
  for (const remaining of [3_000_000, 1_000_000, 0]) {
    p.buffer(remaining)
    t.mock.timers.tick(15_000)
  }
  t.mock.timers.tick(10_000)
  p.frame('session:activity', [])
  t.mock.timers.tick(14_999)
  assert.equal(p.sockets.length, 1)
  t.mock.timers.tick(1)
  assert.equal(p.sockets.length, 2)
  p.open()
  assert.deepEqual(p.sent.map(args => args[2]), ['big', 'big'])
})

test('a denied store still retries in order and actions wait for their own receipt', t => {
  const p = page(t, undefined, true)
  p.open()
  p.send('one')
  p.api.suspend()
  p.send('two')
  p.act('two', 'steer')
  p.act('one', 'cancel')
  p.api.resume()
  p.open()
  assert.deepEqual(p.sent.map(args => args[2]), ['one', 'cancel'])
  p.frame('session:submission', ['tab', { id: 'one', state: 'cancelled' }])
  assert.deepEqual(p.sent.slice(-2), [['tab', 'one', 'cancel'], ['tab', 'text', 'two']])
  p.ack('two')
  assert.deepEqual(p.sent.at(-1), ['tab', 'two', 'steer'])
})

test('cancel before transmission gives the draft back locally without a wire action', async t => {
  const p = page(t)
  p.open()
  p.api.suspend()
  p.send('cancelled')
  p.act('cancelled', 'cancel')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(p.sent.length, 0)
  assert.deepEqual(p.returned, [[['tab', 'text', 'cancelled'], false]])
  assert.equal(p.disk.size, 0)
  p.api.resume()
  p.open()
  assert.equal(p.sent.length, 0)
})

test('a pending steer survives reload and another account never receives the text', t => {
  const a = page(t)
  a.open()
  a.api.suspend()
  a.send('mine')
  a.act('mine', 'steer')
  a.api.resume()
  a.open('bob')
  assert.equal(a.states.at(-1), 'authentication-required')
  const b = page(t, a.disk)
  b.open('bob')
  assert.deepEqual(b.sent, [])
  b.api.clearSubmissions()
  assert.equal(a.disk.size, 1)
  const again = page(t, a.disk)
  again.open()
  again.ack('mine')
  assert.deepEqual(again.sent, [['tab', 'text', 'mine'], ['tab', 'mine', 'steer']])
  again.send('sign-out')
  again.api.clearSubmissions()
  assert.equal(a.disk.size, 0)
})

test('an orphan returns as a draft, old offline records survive an account change', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 })
  const p = page(t)
  p.open()
  p.api.suspend()
  p.send('orphan')
  const again = page(t, p.disk)
  again.open('alice', ['other'])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(again.returned, [[['tab', 'text', 'orphan'], true]])
  assert.equal(p.disk.size, 0)
  p.send('waiting')
  t.mock.timers.tick(86_400_010)
  const next = page(t, p.disk)
  next.open('bob')
  assert.equal(p.disk.size, 1)
  assert.deepEqual(next.sent, [])
  const back = page(t, p.disk)
  back.open()
  assert.deepEqual(back.sent, [['tab', 'text', 'waiting']])
})

test('a connection lost midway through reconciliation cannot strand a new send', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const p = page(t)
  p.open()
  p.frame('workspace:snapshot-start', [])
  p.frame('tab:list-changed', [[{ id: 'tab' }]])
  p.send('waiting')
  assert.equal(p.sent.length, 0)
  t.mock.timers.tick(15_000)
  assert.equal(p.sockets.length, 2)
  p.open()
  assert.deepEqual(p.sent, [['tab', 'text', 'waiting']])
})

test('Escape takes back every unsent message in this chat and never interrupts a later turn', async t => {
  const p = page(t)
  p.open()
  p.api.suspend()
  const original = { text: 'first', attachments: [{ path: '/project/a.txt', name: 'a.txt', ext: 'txt' }] }
  p.api.postMessage({ kind: 'send', channel: 'pty-submit-text', args: ['tab', 'wire', 'a', original] })
  p.send('b')
  p.escape()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(p.returned.map(([args]) => args[2]), ['a', 'b'])
  assert.deepEqual(p.returned[0][0][3], original)
  p.send('new')
  p.api.resume()
  p.open()
  assert.deepEqual(p.sent, [['tab', 'text', 'new']])
})

test('Escape on a silent socket replays only an ID cancellation, never text or Escape', async t => {
  const p = page(t)
  p.open()
  p.send('lost')
  p.send('behind')
  p.escape()
  p.api.dispose()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(p.returned[0][0][2], 'behind')
  const again = page(t, p.disk)
  again.open()
  assert.deepEqual(again.sent, [['tab', 'lost', 'cancel']])
  again.frame('session:submission', ['tab', { id: 'lost', state: 'cancelled' }])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(again.returned, [[['tab', 'text', 'lost'], false]])
  assert.equal(p.disk.size, 0)
})

test('a CLI read wins the race with Cancel and tells the person it was delivered', t => {
  const p = page(t)
  p.open()
  p.send('read')
  p.act('read', 'cancel')
  p.frame('session:submission', ['tab', { id: 'read', state: 'read' }])
  assert.match(p.notices.at(-1)!, /already.*(sent|received)/i)
  assert.deepEqual(p.returned, [])
  assert.equal(p.disk.size, 0)
})

test('an orphan carries its original project through a disconnect and a reload', async t => {
  const p = page(t)
  p.open()
  const selection = { engine: 'claude', model: 'claude-haiku-5-5', effort: 'low' }
  p.frame('tab:list-changed', [[{ id: 'tab', cwd: '/project/sub', ...selection }]])
  p.api.suspend()
  p.send('orphan')
  const next = page(t, p.disk)
  next.open('alice', ['other'])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(next.returned, [[['tab', 'text', 'orphan'], true, '/project/sub', selection]])
})

test('an offline message keeps its original address and returns to the same composer on an engine switch', async t => {
  const p = page(t)
  const destination = { chatKey: 'conversation-00000000-0000-4000-8000-000000000001', conversationId: 'a', cwd: '/project', engine: 'claude' }
  p.open()
  p.frame('tab:list-changed', [[{ id: 'tab', ...destination }]])
  p.send('one')
  assert.deepEqual(p.sent[0][4], destination)
  p.ack('one')
  p.frame('tab:list-changed', [[{ id: 'tab', ...destination, conversationId: undefined }]])
  p.send('two')
  p.send('three')
  p.frame('tab:list-changed', [[{ id: 'tab', ...destination }]])
  assert.deepEqual([...p.disk.values()].map(raw => JSON.parse(raw).conversationId), ['a', 'a'])
  p.frame('tab:list-changed', [[{ id: 'tab', ...destination, engine: 'codex' }]])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(p.returned.find(([args]) => args[2] === 'three'), [['tab', 'text', 'three'], false, '/project', { engine: 'claude', model: undefined, effort: undefined }])
  assert.match(p.notices.at(-1)!, /engine changed/i)
})
