import { describe, expect, it, vi } from 'vitest'
import { asleepChat, h, makeSession, sent, socket } from './session-ws-hibernation.test-support'
import { sendToClient } from './session-io'

const replies = () => vi.mocked(sendToClient).mock.calls.map(([, frame]) => frame)
const submit = { type: 'session:submitText', data: 'keep this message', submissionId: 'held-1' }

describe('bounded socket startup and held delivery', () => {
  it('answers a stalled authentication with an actionable deadline error', async () => {
    let unlock!: (value: null) => void
    h.resolve.mockImplementationOnce(() => new Promise((resolve) => (unlock = resolve)))
    const request = socket.message({ type: 'session:create', token: 'synthetic' })
    await vi.advanceTimersByTimeAsync(30_000)
    try {
      expect(sent(socket)).toContainEqual(
        expect.objectContaining({ type: 'session:error', error: expect.stringMatching(/timed out.*Retry/i) }),
      )
      expect(h.create).not.toHaveBeenCalled()
    } finally {
      unlock(null)
      await request
    }
  })

  it.each(Array.from({ length: 20 }, (_, i) => i + 1))(
    'returns a held message after stalled teardown, repeat %i',
    async () => {
      let unlock!: () => void
      h.hibernate.mockImplementationOnce(() => new Promise<void>((resolve) => (unlock = resolve)))
      const release = vi.fn()
      h.acquire.mockResolvedValueOnce(release)
      await asleepChat()
      const request = socket.message(submit)
      await vi.advanceTimersByTimeAsync(30_000)
      try {
        expect(replies()).toContainEqual(
          expect.objectContaining({ type: 'session:submission', id: 'held-1', state: 'cancelled', rejected: true }),
        )
        expect(release).toHaveBeenCalledTimes(1)
        expect(h.create).toHaveBeenCalledTimes(1)
      } finally {
        unlock()
        await request
      }
    },
  )

  it('refuses a held message if its engine exits before readiness', async () => {
    await asleepChat()
    let exit!: () => void
    const fresh = makeSession('fresh', socket, {
      pty: {
        onExit: (fn: () => void) => {
          exit = fn
          return { dispose: vi.fn() }
        },
      },
    })
    // An installed control has not reported input readiness.
    const { controls } = await import('./cli-control-registry')
    controls.set(fresh as any, { inputReady: () => false } as any)
    h.create.mockResolvedValueOnce(fresh)
    const request = socket.message(submit)
    await vi.advanceTimersByTimeAsync(0)
    exit()
    await request
    expect(replies()).toContainEqual(
      expect.objectContaining({ type: 'session:submission', id: 'held-1', state: 'cancelled', rejected: true }),
    )
    expect(h.destroy).toHaveBeenCalledWith('fresh', 'startup_unclaimed')
    expect(h.submit).not.toHaveBeenCalled()
  })

  it('returns the submission when delivery throws', async () => {
    const session = makeSession('active', socket)
    h.sessions.set(session.id, session)
    h.create.mockResolvedValueOnce(session)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    h.submit.mockImplementationOnce(() => {
      throw new Error('delivery failed')
    })
    await socket.message(submit).catch(() => {})
    expect(replies()).toContainEqual(
      expect.objectContaining({
        type: 'session:submission',
        id: 'held-1',
        state: 'cancelled',
        warning: expect.stringContaining('delivery failed'),
      }),
    )
  })
})
