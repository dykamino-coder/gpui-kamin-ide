// SessionCore and ConfigHandshake for a host with its own views: the protocol
// decisions are the core's, the host only records what it is asked to show.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConfigHandshake, SESSION_TAKEN_CLOSE_CODE, SessionCore, type CoreHost } from '../host.js'
import { fakeSockets, type FakeSocket } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

type Frame = { type: string; [field: string]: unknown }

function tab(conversationId: string | null = 'A', terminal?: (code: number) => string | undefined) {
  const net = fakeSockets()
  const shown: string[] = []
  const frames: Frame[] = []
  let sessionId: string | undefined
  const start = (socket: FakeSocket) => {
    const resume = core.identity.resumeTarget()
    core.identity.starting()
    socket.send(JSON.stringify(resume ? { type: 'session:resume', conversationId: resume } : { type: 'session:create' }))
  }
  const host: CoreHost<FakeSocket, Frame> = {
    label: 'tab',
    endpoint: () => 'ws://bridge/session',
    disposed: () => false,
    sessionId: () => sessionId,
    authenticated: () => sessionId !== undefined,
    connecting: () => shown.push('connecting'),
    socketError: () => shown.push('error'),
    opened: start,
    start,
    dispatch: (frame) => {
      if (frame.type === 'session:created') {
        sessionId = String(frame.sessionId)
        core.link.confirmed()
        core.confirmed()
        core.reattached()
      }
      frames.push(frame)
    },
    socketClosed: () => (sessionId = undefined),
    disconnected: () => shown.push('disconnected'),
    peerClosed: (code) => shown.push(`closed ${code}`),
    retrying: () => shown.push('retrying'),
    mayRedial: () => true,
    terminal,
    showHeld: (error, code) => shown.push(`held ${error}${code ? ` (${code})` : ''}`),
    showParked: () => shown.push('parked'),
    showNotFound: () => shown.push('not found'),
    offerChoice: (reason) => shown.push(`offer ${reason}`),
    closeChoice: () => {},
    leavingConversation: () => shown.push('leaving'),
    conversationReset: (kind) => shown.push(`reset ${kind}`),
    adopted: (id) => shown.push(`adopted ${id}`),
    detached: () => {},
    disconnect: () => {
      core.link.halt()
      core.link.teardown()
    },
    rebinding: () => {},
    desk: { emit: () => {}, keep: () => {}, resubmit: () => {}, closed: () => false, ready: () => sessionId !== undefined },
  }
  const core: SessionCore<FakeSocket, Frame> = new SessionCore(host, net.factory, conversationId)
  const receive = (frame: Frame) => {
    const own = core.receive(frame)
    if (own) host.dispatch(own)
  }
  return { core, net, shown, frames, receive, sessionId: () => sessionId }
}

it('resumes the stored conversation and consumes its own protocol frames', () => {
  const t = tab('A')
  t.core.connect()
  t.net.latest().open()
  expect(t.net.latest().sent[0]).toEqual({ type: 'session:resume', conversationId: 'A' })
  t.receive({ type: 'session:created', sessionId: 's1' })
  expect(t.sessionId()).toBe('s1')
  t.receive({ type: 'session:closing' })
  t.receive({ type: 'session:handoff', sessionId: 'other' })
  expect(t.frames.map((frame) => frame.type)).toEqual(['session:created'])
  // A newer conversation id is adopted and acknowledged.
  expect(t.core.adopt('B', 1, 's1')).toBe(true)
  expect(t.shown).toContain('adopted B')
  expect(t.net.latest().last('session:conversation-id-ack')).toMatchObject({ conversationId: 'B', revision: 1 })
})

it('holds a resume the server could not find until the user chooses, keeping the stored id', () => {
  const t = tab('A')
  t.core.connect()
  t.net.latest().open()
  t.receive({ type: 'session:resume-not-found' })
  expect(t.shown).toEqual(['connecting', 'reset not-found', 'not found'])
  expect(t.core.identity.conversationId).toBe('A')
  // The user leaves the conversation: the open socket carries a create.
  t.core.chooseNewConversation()
  expect(t.shown).toContain('leaving')
  expect(t.net.latest().last('session:create')).toBeDefined()
})

it('holds after a terminal close and an explicit connect retries', () => {
  const t = tab('A', (code) => (code === 4001 ? 'token refused' : undefined))
  t.core.connect()
  t.net.latest().open()
  t.net.latest().drop(4001, 'Invalid token')
  expect(t.shown.at(-1)).toBe('held token refused (4001)')
  vi.advanceTimersByTime(60_000)
  expect(t.net.sockets).toHaveLength(1)
  t.core.connect()
  expect(t.net.sockets).toHaveLength(2)
})

it('retries any other close, and a session taken by another window waits for the user', () => {
  const t = tab('A')
  t.core.connect()
  t.net.latest().open()
  t.net.latest().drop(1006)
  expect(t.shown.slice(-2)).toEqual(['closed 1006', 'retrying'])
  vi.advanceTimersByTime(10_000)
  expect(t.net.sockets).toHaveLength(2)
  t.net.latest().open()
  t.net.latest().drop(SESSION_TAKEN_CLOSE_CODE, 'Session taken')
  expect(t.shown.at(-1)).toMatch(/^held /)
  vi.advanceTimersByTime(60_000)
  expect(t.net.sockets).toHaveLength(2)
})

it('defers history stamped with an identity the tab has not adopted, then replays it in order', () => {
  const t = tab('A')
  t.core.connect()
  t.net.latest().open()
  t.receive({ type: 'session:created', sessionId: 's1' })
  const page = (revision: number) => ({ type: 'session:history', revision, sessionId: 's1', conversationId: 'B' })
  expect(t.core.holdsHistory(page(1))).toBe(true)
  expect(t.core.holdsHistory({ ...page(1), sessionId: 'old' })).toBe(true)
  t.core.adopt('B', 1, 's1')
  const replayed: Frame[] = []
  t.core.releaseHistory((frame) => replayed.push(frame))
  expect(replayed).toEqual([page(1)])
  expect(t.core.holdsHistory(page(1))).toBe(false)
})

// NOT-LOADED: a woken chat's new session streams its history (and the rows its
// CLI wrote while starting) before session:restarted names it. Dropped, those
// rows were missing from the view; they wait for the session instead.
it('keeps history of a session the tab is about to be told about until it adopts that session', () => {
  const t = tab('A')
  t.core.connect()
  t.net.latest().open()
  t.receive({ type: 'session:created', sessionId: 's1' })
  t.core.adopt('B', 1, 's1')
  const page = (sessionId: string) => ({ type: 'session:history', revision: 1, sessionId, conversationId: 'B' })
  expect(t.core.holdsHistory(page('s2'))).toBe(true)
  const early: Frame[] = []
  t.core.releaseHistory((frame) => early.push(frame))
  expect(early, 'still not the tab session').toEqual([])
  t.receive({ type: 'session:created', sessionId: 's2' })
  t.core.adopt('B', 1, 's2')
  const replayed: Frame[] = []
  t.core.releaseHistory((frame) => replayed.push(frame))
  expect(replayed).toEqual([page('s2')])
  expect(t.core.holdsHistory(page('s2'))).toBe(false)
  // A frame of a session the tab left does not wait behind the next one.
  expect(t.core.holdsHistory(page('s1'))).toBe(true)
  expect(t.core.holdsHistory(page('s3'))).toBe(true)
  t.receive({ type: 'session:created', sessionId: 's3' })
  t.core.adopt('B', 1, 's3')
  const third: Frame[] = []
  t.core.releaseHistory((frame) => third.push(frame))
  expect(third).toEqual([page('s3')])
})

it('answers the hook upload only when both the upload and the server request are in', async () => {
  const sent: Frame[] = []
  let upload!: (ok: boolean) => void
  const socket = {} as FakeSocket
  const changed = vi.fn()
  const hooks = new ConfigHandshake<FakeSocket>({
    prepare: () => new Promise<boolean>((resolve) => (upload = resolve)),
    changed,
    socket: () => socket,
    current: (sock) => sock === socket,
    send: (frame) => sent.push(frame),
  })
  hooks.await(socket)
  expect(hooks.receive({ type: 'session:config-request', attachId: 'a1' })).toBe(true)
  expect(sent).toEqual([])
  upload(true)
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]).toEqual({ type: 'session:config-ready', attachId: 'a1', hookSyncFailed: false, codexHookProtocol: 1 })
  expect(hooks.failed).toBe(false)
  expect(hooks.fields()).toEqual({ codexHookProtocol: 1, hookSyncFailed: false })
  expect(changed).toHaveBeenCalledOnce()
  // session:created is the host's frame too.
  expect(hooks.receive({ type: 'session:created' })).toBe(false)
})

it('keeps what was picked for a chat that goes on under a new identity, and only for that one', () => {
  for (const [continues, reset] of [['A', 'reset continued'], ['C', 'reset changed'], [undefined, 'reset changed']]) {
    const t = tab('A')
    t.core.connect()
    t.net.latest().open()
    t.receive({ type: 'session:created', sessionId: 's1' })
    expect(t.core.adopt('B', 1, 's1', 's1', continues)).toBe(true)
    expect(t.shown).toContain(reset)
  }
})
