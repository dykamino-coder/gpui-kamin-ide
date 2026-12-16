// Peers of different releases on the submission wire, from the client's side:
// what this client does with a newer server's receipts, what it sends a
// 1.0.179/1.0.180 server (which states no format), and what the user gets when
// a frame is refused on either side. The session and its socket stay.
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest'
import { SubmissionContractError } from '@kamin/bridge-submissions'
import { legacyActionKeys, legacyRequestKeys, wireCases } from '@kamin/bridge-submissions/fixtures'
import {
  ACTION_NOT_SENT,
  BridgeSession,
  SubmissionDesk,
  UNREADABLE_REFUSAL,
  type DeskHost,
  type SubmissionUpdate,
} from '../index.js'
import { fakeSockets } from './fake-socket.js'

let warn: MockInstance<typeof console.warn>
beforeEach(() => {
  vi.useFakeTimers()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  warn.mockRestore()
  vi.useRealTimers()
})

function started(created: Record<string, unknown>) {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: net.factory })
  const rows: SubmissionUpdate[] = []
  chat.onReceipt((row) => rows.push(row))
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1', ...created })
  return { net, chat, rows, socket: net.latest() }
}

it('states its format in the start frame', () => {
  const { socket } = started({})
  expect(socket.sent[0]).toMatchObject({ type: 'session:create', submissionWire: 1 })
})

it('reads a newer server’s receipt state as no change, keeps the socket and settles on the next receipt', async () => {
  const { chat, rows, socket, net } = started({ submissionWire: 2 })
  const id = chat.submit('hello')!
  const settled = chat.settled(id)
  socket.frame({ type: 'session:submission', sessionId: 's1', id, text: 'hello', state: 'steering', cancelable: true })
  expect(rows.at(-1)).toMatchObject({ id, cancelable: true })
  expect(rows.at(-1)).not.toHaveProperty('state')
  socket.frame({ type: 'session:submission', sessionId: 's1', id, localResponse: 'models', localResponseKind: 'model-list' })
  socket.frame({ type: 'session:submission', sessionId: 's1', id, state: 'read' })
  await expect(settled).resolves.toMatchObject({ id, state: 'read' })
  expect(socket.closed).toBeNull()
  expect(net.sockets).toHaveLength(1)
  expect(chat.state.status).toBe('authenticated')
  // Reported by field, without content, once per kind of degradation.
  const reports = warn.mock.calls.map((call) => String(call[0]))
  expect(reports.some((line) => line.includes('state'))).toBe(true)
  expect(reports.some((line) => line.includes('localResponseKind'))).toBe(true)
  expect(reports.join(' ')).not.toContain('hello')
})

it('skips a receipt that names no message without reattaching', async () => {
  const { chat, socket, net } = started({ submissionWire: 1 })
  socket.frame({ type: 'session:submission', sessionId: 's1', state: 'read' })
  socket.frame({ type: 'session:submission', sessionId: 's1', state: 'read' })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(socket.closed).toBeNull()
  expect(net.sockets).toHaveLength(1)
  expect(chat.state.status).toBe('authenticated')
  const skipped = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('skipped'))
  expect(skipped).toHaveLength(1)
  expect(skipped[0]).toContain('skipped server event session:submission field(s) id')
})

it('sends a 1.0.179/1.0.180 server, which states no format, only what it reads', () => {
  const { chat, socket } = started({})
  const id = chat.submit('hello', { original: { text: 'hello', attachments: [{ path: '/u/a.txt', name: 'a.txt', ext: '.txt' }] } })!
  const send = socket.last('session:submitText')!
  for (const key of Object.keys(send)) expect(legacyRequestKeys).toContain(key)
  socket.frame({ type: 'session:submission', sessionId: 's1', id, state: 'queued', cancelable: true })
  chat.action(id, 'close-dialog')
  const action = socket.last('session:submission-action')!
  for (const key of Object.keys(action)) expect(legacyActionKeys).toContain(key)
})

it('returns a message the server refused and keeps the session', async () => {
  const { chat, socket } = started({})
  const id = chat.submit('hello')!
  const settled = chat.settled(id)
  // The answer of this server to a frame it cannot read (and of 1.0.179 to a failed start).
  const refusal = wireCases.find((c) => c.name === 'refusal before a session exists has no session id')!
  socket.raw(refusal.json.replace('"id":"q2"', `"id":"${id}"`))
  await expect(settled).resolves.toMatchObject({ id, state: 'cancelled', rejected: true, text: 'hello' })
  expect(socket.closed).toBeNull()
  expect(chat.state.status).toBe('authenticated')
  socket.frame({ type: 'session:submission', sessionId: 's1', id: 'other', actionRejected: true, warning: 'Not sent' })
  expect(socket.closed).toBeNull()
})

function desk(host: Partial<DeskHost>) {
  const rows: SubmissionUpdate[] = []
  const kept: string[] = []
  const full: DeskHost = {
    emit: (row) => rows.push(row),
    keep: (id) => kept.push(id),
    transmit: () => {},
    send: () => true,
    resubmit: () => {},
    closed: () => false,
    refusing: () => false,
    ready: () => true,
    holdFor: () => null,
    ...host,
  }
  return { desk: new SubmissionDesk(full), rows, kept }
}

it('returns a send its own contract refuses, with the reason', () => {
  const { desk: d, rows, kept } = desk({ transmit: () => { throw new SubmissionContractError('data') } })
  expect(d.submit('hello', 'q1')).toBe(false)
  expect(rows).toEqual([expect.objectContaining({ id: 'q1', text: 'hello', rejected: true, warning: UNREADABLE_REFUSAL })])
  expect(kept).toEqual(['q1'])
})

it('marks an action the link did not send while connected', () => {
  const { desk: d, rows } = desk({ send: () => false })
  d.action('q1', 'close-dialog')
  expect(rows).toEqual([{ id: 'q1', actionRejected: true, warning: ACTION_NOT_SENT }])
  const offline = desk({ send: () => false, ready: () => false })
  offline.desk.action('q1', 'close-dialog')
  expect(offline.rows).toEqual([])
})
