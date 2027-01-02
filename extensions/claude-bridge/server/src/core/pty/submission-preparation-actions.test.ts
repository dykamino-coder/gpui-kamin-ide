import 'reflect-metadata'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import * as calls from './session-mcp-call'
import * as media from '../conversation/media-sidecar'
import { submitTextToSession } from './session-io'
import { inputBudget } from './session-input-budget'
import { prepareMessageFile } from './message-file'
import { closeSessionQueues, retireSessionQueues } from './session-exit-queue'
import { handleSessionSubmissionAction } from './session-ws-input-handlers'

beforeEach(() => {
  vi.spyOn(calls, 'sendMcpCall').mockResolvedValue({
    content: [{ type: 'image', mimeType: 'image/png', data: 'eA==' }],
  })
  vi.spyOn(media, 'saveMedia').mockResolvedValue(undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
})
const current = vi.hoisted(() => ({ session: undefined as PtySession | undefined }))
vi.mock('./session-manager', () => ({ getSession: () => current.session }))
vi.mock('./message-file', async (original) => ({
  ...(await original<typeof import('./message-file')>()),
  prepareMessageFile: vi.fn(),
}))

for (const engine of ['claude', 'codex', 'antigravity'] as const) {
  it.each(['cancel head', 'cancel waiting', 'switch or restart', 'exit'])(
    '%s during ' + engine + ' preparation',
    async (action) => {
      const write = Promise.withResolvers<string>()
      vi.mocked(prepareMessageFile).mockReturnValueOnce(write.promise)
      const submit = vi.fn()
      const frames: { id: string; rejected?: boolean; takenBack?: boolean; restore?: unknown; sessionId: string }[] = []
      const session = (current.session = {
        engine,
        id: 'live',
        state: 'running',
        settingsDir: '/test',
        agentInput: { submit },
        ws: { readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)) },
      } as unknown as PtySession)
      const drafts = ['first', 'second'].map((name) => ({
        text: name,
        attachments: [{ path: '/' + name + '.png', name: name + '.png', ext: 'png' }],
      }))
      submitTextToSession(session, 'x'.repeat(20481), 'first', { original: drafts[0] })
      submitTextToSession(session, 'later', 'second', { original: drafts[1] })
      const single = action.startsWith('cancel')
      const head = action === 'cancel head'
      if (single) {
        await handleSessionSubmissionAction({ authenticatedSessionId: 'live', ws: session.ws } as never, {
          type: 'session:submission-action',
          action: 'cancel',
          id: head ? 'first' : 'second',
        })
        await new Promise((done) => setImmediate(done))
        expect(submit).toHaveBeenCalledTimes(head ? 1 : 0)
      } else
        for (let i = 0; i < 2; i++) {
          if (action === 'exit') closeSessionQueues(session)
          else expect(retireSessionQueues(session)).toEqual({ moved: [], returned: [] })
        }
      const returned = single ? [drafts[head ? 0 : 1]] : drafts
      expect(frames.filter((f) => f.rejected)).toMatchObject(
        returned.map((d) => ({ id: d!.text, sessionId: 'live', restore: d })),
      )
      expect(frames.filter((f) => f.rejected).map((f) => f.takenBack)).toEqual(single ? [true] : [undefined, undefined])
      if (!single) expect(inputBudget(session).holdsMessage()).toBe(false)
      write.resolve('prepared')
      await new Promise((done) => setImmediate(done))
      expect(submit.mock.calls.map((row) => row[0])).toEqual(single ? [head ? 'later' : 'prepared'] : [])
      expect(frames.filter((f) => f.rejected)).toHaveLength(returned.length)
    },
  )
}

it.each(['claude', 'codex', 'antigravity'] as const)(
  '%s cancellation during the upload read advances once and revokes the pending capture',
  async (engine) => {
    const submit = vi.fn()
    const frames: { id: string; rejected?: boolean }[] = []
    const session = (current.session = {
      engine,
      id: 'live',
      state: 'running',
      settingsDir: '/test',
      agentInput: { submit },
      ws: { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)) },
    } as unknown as PtySession)
    const original = { text: 'photo', attachments: [{ path: '/a.png', name: 'a.png', ext: 'png' }] }
    const read = Promise.withResolvers<Awaited<ReturnType<typeof calls.sendMcpCall>>>()
    vi.mocked(calls.sendMcpCall).mockClear().mockReturnValueOnce(read.promise)
    vi.mocked(media.saveMedia).mockClear()
    submitTextToSession(session, 'photo', 'a', { original })
    submitTextToSession(session, 'next', 'b')
    expect(calls.sendMcpCall).toHaveBeenCalledOnce()
    expect(submit).not.toHaveBeenCalled()
    await handleSessionSubmissionAction({ authenticatedSessionId: 'live', ws: session.ws } as never, {
      type: 'session:submission-action',
      action: 'cancel',
      id: 'a',
    })
    expect(frames.filter((x) => x.rejected)).toMatchObject([{ id: 'a', restore: original }])
    expect(submit.mock.calls.map((row) => row[0])).toEqual(['next'])
    read.resolve({ content: [{ type: 'image', mimeType: 'image/png', data: 'eA==' }] })
    await new Promise((done) => setImmediate(done))
    expect(media.saveMedia).not.toHaveBeenCalled()
    expect(submit).toHaveBeenCalledOnce()
  },
)

const asks = (session: PtySession, action: string) =>
  handleSessionSubmissionAction({ authenticatedSessionId: 'live', ws: session.ws } as never, {
    type: 'session:submission-action',
    action: action as 'steer',
    id: 'first',
  })

it.each(['codex', 'antigravity'] as const)('%s hears of a steer once the message is prepared', async (engine) => {
  const write = Promise.withResolvers<string>()
  vi.mocked(prepareMessageFile).mockReturnValueOnce(write.promise)
  const order: string[] = []
  const frames: { actionRejected?: boolean }[] = []
  const session = (current.session = {
    engine,
    id: 'live',
    state: 'running',
    settingsDir: '/test',
    agentInput: { submit: () => order.push('message'), action: (_: string, name: string) => void order.push(name) },
    ws: { readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)) },
  } as unknown as PtySession)
  submitTextToSession(session, 'x'.repeat(20481), 'first')
  await asks(session, 'steer')
  expect(order).toEqual([])
  write.resolve('prepared')
  await new Promise((done) => setImmediate(done))
  expect(order).toEqual(['message', 'steer'])
  expect(frames.some((frame) => frame.actionRejected)).toBe(false)
})

it('a steer of a message that has gone by itself is not refused, a later push is', async () => {
  const frames: { actionRejected?: boolean; warning?: string }[] = []
  const session = (current.session = {
    engine: 'codex',
    id: 'live',
    state: 'running',
    settingsDir: '/test',
    agentInput: { submit: vi.fn(), action: () => 'already on its way' },
    ws: { readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)) },
  } as unknown as PtySession)
  submitTextToSession(session, 'short', 'first')
  await asks(session, 'steer')
  expect(frames.filter((frame) => frame.actionRejected)).toEqual([])
  await asks(session, 'push')
  expect(frames.filter((frame) => frame.actionRejected)).toMatchObject([{ warning: 'already on its way' }])
})
