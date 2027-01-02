// Paged history: start field, page requests, response routing, replay status,
// and that the session's history side keeps no records.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  BridgeSession,
  historyPage,
  historyStart,
  historyStatus,
  olderPageRequest,
  segmentRequest,
  sessionStartFrame,
  type HistoryAnswer,
} from '../host.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const cursor = { head: 'h', pos: 120, lastPos: 100, lastUuid: 'u' }

it('starts paged, from a cursor, or with a cursor the server proves first', () => {
  expect(historyStart()).toEqual({ mode: 'paged' })
  expect(historyStart(cursor)).toEqual({ mode: 'paged', cursor })
  expect(historyStart(cursor, true)).toEqual({ mode: 'paged', pageProof: cursor })
  expect(sessionStartFrame({ token: 't', conversationId: 'c', history: historyStart(cursor) }).history).toEqual({
    mode: 'paged',
    cursor,
  })
})

it('a new chat can name the server session it replaces; a resume never does', () => {
  expect(sessionStartFrame({ token: 't', previousSessionId: 's0' })).toMatchObject({
    type: 'session:create',
    previousSessionId: 's0',
  })
  expect(sessionStartFrame({ token: 't', conversationId: 'c', previousSessionId: 's0' })).not.toHaveProperty(
    'previousSessionId',
  )
})

it('asks for older pages and archived segments', () => {
  expect(olderPageRequest(200)).toEqual({ type: 'jsonl:segment-request', fromTs: '', toTs: '', beforePos: 200, paged: true })
  expect(olderPageRequest(200, { fromTs: 'a', toTs: 'b' })).toMatchObject({ fromTs: 'a', toTs: 'b', beforePos: 200 })
  expect(segmentRequest('a', 'b')).toEqual({ type: 'jsonl:segment-request', fromTs: 'a', toTs: 'b', paged: true })
})

it('keeps the cursor when the live watcher has not opened its file yet', () => {
  const cold = { fromTs: '', toTs: '', beforePos: 3024871, nextPos: 0, bytesRead: 0, records: [] }
  expect(historyPage({ ...cold, unavailable: 'no' }).kind).toBe('invalid')
  expect(historyPage(cold)).toEqual({ kind: 'older', page: { ...cold, unavailable: true } })
  for (const page of [{ ...cold, endPos: 0 }, { ...cold, toTs: 'archive' }, { ...cold, beforePos: 0 }, { ...cold, bytesRead: 14 }])
    expect(historyPage(page)).toEqual({ kind: 'older', page })
})

it('routes a response by what it answers', () => {
  const older = { type: 'jsonl:segment-response', fromTs: '', toTs: '', records: [{ uuid: '1' }], beforePos: 50, nextPos: 10, truncated: true }
  expect(historyPage(older)).toEqual({ kind: 'older', page: older })
  expect(historyPage({ type: 'jsonl:segment-response', fromTs: 'a', toTs: 'b', records: [{ uuid: '2' }], nextPos: 3 })).toEqual({
    kind: 'segment',
    page: { fromTs: 'a', toTs: 'b', records: [{ uuid: '2' }], nextPos: 3 },
  })
  expect(historyPage({ fromTs: '', toTs: '', records: [1], beforePos: 50 })).toMatchObject({ kind: 'invalid', older: true, page: { beforePos: 50 } })
})

it('reads the replay status the way older servers announce it too', () => {
  expect(historyStatus({ status: 'watching' })).toEqual({ status: 'watching', compacted: false, replayComplete: false })
  expect(historyStatus({ status: 'watching', replayProgress: { sent: 1, total: 2 } })).toEqual({
    status: 'watching',
    compacted: false,
  })
  const segmentIndex = { boundaries: [{ ts: 't' }], counts: [3] }
  expect(historyStatus({ status: 'watching', replayComplete: true, segmentIndex, fileHead: 'f' })).toEqual({
    status: 'watching',
    compacted: false,
    replayComplete: true,
    segmentIndex,
    fileHead: 'f',
  })
})

it('a session hands each page to its listeners once and keeps only the segment index', () => {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'http://h', token: 't', cwd: '/w', socket: net.factory })
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's' })
  const answers: HistoryAnswer[] = []
  chat.history.onPage((answer) => answers.push(answer))
  expect(chat.history.older(500)).toBe(true)
  expect(net.latest().last('jsonl:segment-request')).toMatchObject({ beforePos: 500 })
  const records = Array.from({ length: 1000 }, (_, index) => ({ uuid: `r${index}` }))
  net.latest().frame({ type: 'jsonl:segment-response', fromTs: '', toTs: '', records, beforePos: 500 })
  expect(answers).toHaveLength(1)
  expect(answers[0]!.page.records).toHaveLength(1000)
  const segmentIndex = { boundaries: [{ ts: 't' }], counts: [1000] }
  net.latest().frame({ type: 'jsonl:status', status: 'watching', replayComplete: true, segmentIndex })
  expect(chat.history.segmentIndex).toEqual(segmentIndex)
  expect(chat.history.replayComplete).toBe(true)
  // No copy of the records anywhere in the history side.
  expect(JSON.stringify(chat.history)).not.toContain('r999')
  net.latest().frame({ type: 'jsonl:status', status: 'watching', compacted: true })
  expect(chat.history.segmentIndex).toBeNull()
  chat.close()
  expect(chat.history.older(1)).toBe(false)
})

it.each(['claude', 'codex', 'antigravity'] as const)('%s: a changed conversation drops the old history at once', (engine) => {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'http://h', token: 't', cwd: '/w', socket: net.factory, engine })
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's' })
  net.latest().frame({ type: 'session:conversation-id', sessionId: 's', conversationId: 'old', revision: 1 })
  const segmentIndex = { boundaries: [{ ts: 't' }], counts: [2] }
  net.latest().frame({ type: 'jsonl:status', status: 'watching', replayComplete: true, segmentIndex })
  const statuses: { compacted: boolean }[] = []
  chat.history.onStatus((status) => statuses.push(status))
  net.latest().frame({ type: 'session:conversation-id', sessionId: 's', conversationId: 'new', revision: 2 })
  // Before any frame of the new transcript, with no reconnect.
  expect(statuses).toEqual([{ status: 'searching', compacted: true }])
  expect(chat.history.segmentIndex).toBeNull()
  expect(chat.history.replayComplete).toBe(false)
  expect(net.sockets).toHaveLength(1)
  chat.close()
})

it('a page waits for the session, and is asked again when its connection went', async () => {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'http://h', token: 't', cwd: '/w', socket: net.factory })
  const asked = () => net.latest().sent.filter((frame) => frame.type === 'jsonl:segment-request')
  chat.connect()
  net.latest().open()
  const page = chat.history.olderPage(50)
  expect(asked()).toEqual([])
  net.latest().frame({ type: 'session:created', sessionId: 's' })
  expect(asked()).toHaveLength(1)
  net.latest().terminate()
  chat.connect()
  net.latest().open()
  expect(asked()).toEqual([])
  net.latest().frame({ type: 'session:created', sessionId: 's2' })
  expect(asked()).toEqual([olderPageRequest(50)])
  net.latest().frame({ type: 'jsonl:segment-response', fromTs: '', toTs: '', records: [{ uuid: '1' }], beforePos: 50, nextPos: 10 })
  expect(await page).toMatchObject({ beforePos: 50, records: [{ uuid: '1' }] })
  net.latest().terminate()
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's3' })
  expect(asked()).toEqual([])
  chat.close()
})

it('asks for no page before the server has accepted the session', () => {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'http://h', token: 't', cwd: '/w', socket: net.factory })
  chat.connect()
  net.latest().open()
  expect(chat.history.older(1)).toBe(false)
  expect(chat.history.segment('a', 'b')).toBe(false)
  net.latest().frame({ type: 'session:created', sessionId: 's' })
  expect(chat.history.older(1)).toBe(true)
  expect(net.latest().sent.filter((frame) => frame.type === 'jsonl:segment-request')).toHaveLength(1)
  chat.close()
})
