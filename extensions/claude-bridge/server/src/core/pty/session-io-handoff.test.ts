// The first turn of an engine that joined a conversation carries the history
// as a hidden block. A slash command typed first goes to the CLI, not to the
// model: with the block after it, agy took "/compact" plus the history for a
// prompt and ran a turn (live 02.12). The block waits for the next message.
import 'reflect-metadata'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const pending = vi.hoisted(() => ({ context: null as string | null, native: false }))
vi.mock('../conversation/turn-context', async (actual) => ({
  ...(await actual<object>()),
  takeTurnContext: () => {
    const text = pending.context
    pending.context = null
    return text
  },
  peekTurnContext: () => pending.context,
  pendingNativeDelivery: () => pending.native,
  acknowledgeTurnContext: (_ref: unknown, text: string) => {
    if (pending.context === text) pending.context = null
  },
}))

import { closeTerminalQueue, submitTextToSession, trySendToClient } from './session-io'
import { holdSessionPublication } from './session-publication'
import { clearSessionInputState, setSessionPromptReady } from './session-input-coordinator'
import { SessionCliControl } from './session-cli-control'
import type { CliModTransport } from './cli-mod-transport'
import type { PtySession } from '../types/pty'
import * as drivers from './engine-drivers'
import {
  driverSettles,
  hasPendingTerminalCommand,
  refuseTerminalCommand,
  settleTerminalCommand,
} from './terminal-command-receipts'

function fakeSession() {
  const writes: string[] = []
  let echo: ((d: string) => void) | null = null
  const pty = {
    write: (d: string) => {
      writes.push(d)
      if (d.includes('\x1b[200~')) setTimeout(() => echo?.('echo'), 1)
    },
    onData: (cb: (d: string) => void) => {
      echo = cb
      return { dispose: () => void (echo = null) }
    },
  }
  const session = {
    id: 's',
    state: 'running',
    ws: { readyState: 3 },
    pty,
    lastActivityAt: new Date(),
    conversation: { id: 'c', dir: '/nonexistent' },
  } as unknown as PtySession
  /** The text the CLI received last: a bracketed paste or a typed line. */
  const delivered = (): string => {
    const last = writes.filter((w) => w !== '\r').at(-1) ?? ''
    return last.includes('\x1b[200~') ? last.slice(last.indexOf('\x1b[200~') + 6, last.indexOf('\x1b[201~')) : last
  }
  return { session, delivered }
}

async function send(session: PtySession, text: string): Promise<void> {
  setSessionPromptReady(session, true)
  submitTextToSession(session, text)
  await vi.advanceTimersByTimeAsync(3000)
}

it.each([false, true])('returns first-turn messages if teardown races prompt readiness (%s)', async (ready) => {
  const { session, delivered } = fakeSession()
  pending.context = 'pending context'
  const cancelled: string[] = []
  session.ws = {
    readyState: 1,
    send(raw: string) {
      const frame = JSON.parse(raw)
      if (frame.state === 'cancelled') cancelled.push(frame.id)
    },
  } as any
  submitTextToSession(session, 'first', 'one')
  submitTextToSession(session, 'second', 'two')
  if (ready) setSessionPromptReady(session, true)
  closeTerminalQueue(session)
  clearSessionInputState(session)
  await vi.advanceTimersByTimeAsync(0)
  expect(cancelled).toEqual(['one', 'two'])
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(11000)
  expect(delivered()).toBe('')
  expect(pending.context).toBe('pending context')
})

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  pending.context = null
  pending.native = false
})

it.each(['claude', 'codex', 'antigravity'])(
  '%s rejects a message with one final receipt while native delivery is pending',
  async (engine) => {
    const { session, delivered } = fakeSession()
    session.engine = engine as any
    const frames: any[] = []
    session.ws = { readyState: 1, send: (raw: string) => frames.push(JSON.parse(raw)) } as any
    pending.native = true
    submitTextToSession(session, 'Do not send', 'pending-submission')
    await vi.advanceTimersByTimeAsync(3000)
    expect(delivered()).toBe('')
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({ id: 'pending-submission', state: 'cancelled', rejected: true })
    expect(frames[0].warning).toContain('Native continuation is pending')
  },
)

describe('publishing the source while a target accepts its native history', () => {
  it.each(['claude', 'codex', 'antigravity'])(
    '%s keeps both clients growing on rollback and discards only unshown frames on commit',
    (engine) => {
      const clients = [[], []] as Array<unknown[]>
      const sockets = clients.map((frames) => ({
        readyState: 1,
        bufferedAmount: 0,
        send: (raw: string) => frames.push(JSON.parse(raw)),
      }))
      const publish = (text: string) =>
        sockets.forEach((ws) =>
          trySendToClient(
            ws as never,
            {
              type: 'streaming-delta',
              sessionId: engine,
              text,
            } as never,
          ),
        )
      publish('shown before preparation')
      const failed = holdSessionPublication(engine)
      publish('continued while target failed')
      expect(clients[0]).toHaveLength(1)
      failed.finish(false)
      expect(clients[0]).toEqual(clients[1])
      expect(clients[0]).toHaveLength(2)
      const accepted = holdSessionPublication(engine)
      publish('never shown after the cut')
      accepted.check()
      accepted.finish(true)
      expect(clients[0]).toEqual(clients[1])
      expect(clients[0]).toHaveLength(2)
      publish('source remains usable after rollback')
      expect(clients[0]).toHaveLength(3)
    },
  )

  it('releases every frame and refuses a switch if the bounded publication buffer overflows', () => {
    const frames: unknown[] = []
    const ws = { readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)) }
    const publication = holdSessionPublication('overflow')
    for (let i = 0; i < 18; i++)
      trySendToClient(
        ws as never,
        {
          type: 'streaming-delta',
          sessionId: 'overflow',
          text: 'x'.repeat(1024 * 1024),
        } as never,
      )
    expect(() => publication.check()).toThrow('grew too large')
    publication.finish(false)
    expect(frames).toHaveLength(18)
  })

  it('does not publish or buffer more unshown output after the target has accepted the cut', () => {
    const frames: unknown[] = []
    const ws = { readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)) }
    const publication = holdSessionPublication('accepted')
    publication.seal()
    for (let i = 0; i < 18; i++)
      trySendToClient(
        ws as never,
        {
          type: 'streaming-delta',
          sessionId: 'accepted',
          text: 'x'.repeat(1024 * 1024),
        } as never,
      )
    expect(() => publication.check()).not.toThrow()
    publication.finish(true)
    expect(frames).toHaveLength(0)
  })
})

describe('the history block of a joining engine', () => {
  it.each([0, 1, 32, 33, 65])(
    'hands the next question to the mod after a refused command and %i local commands',
    async (count) => {
      const f = fakeSession()
      const frames: any[] = []
      f.session.engine = 'claude'
      vi.spyOn(drivers, 'engineDriver').mockReturnValue({
        ...drivers.engineDriver('claude'),
        informationCommands: { help: { opensPanel: true, read: async () => 'CLI help' } },
      })
      f.session.ws = { readyState: 1, send: (raw: string) => frames.push(JSON.parse(raw)) } as any
      const submit = vi.fn((_text: string, _fallback: () => void, _id: string, accepted: () => void) => {
        accepted()
        return true
      })
      const mod = {
        holdsWhileBusy: true,
        healthy: () => true,
        whenEmpty: () => {},
        submit,
        withdrawSubmission: vi.fn(() => false),
      } as unknown as CliModTransport
      const control = new SessionCliControl(f.session, mod)
      driverSettles(f.session)
      setSessionPromptReady(f.session, true)
      submitTextToSession(f.session, '/compact', 'refused')
      await vi.advanceTimersByTimeAsync(3000)
      expect(refuseTerminalCommand(f.session, 'compact', 'Nothing to compact yet')).toBe(true)
      for (let i = 0; i < count; i++) {
        setSessionPromptReady(f.session, true)
        submitTextToSession(f.session, '/help', `local-${i}`)
        await vi.advanceTimersByTimeAsync(1)
        expect(frames.filter((frame) => frame.id === `local-${i}` && frame.committed)).toHaveLength(1)
        expect(frames.at(-1)).toMatchObject({ localResponse: 'CLI help' })
      }
      expect(hasPendingTerminalCommand(f.session)).toBe(false)
      submitTextToSession(f.session, 'the next question', 'question')
      expect(submit).toHaveBeenCalledTimes(2)
      expect(submit.mock.calls.at(-1)![0]).toBe('the next question')
      expect(frames.at(-1)).toMatchObject({ id: 'question', state: 'sending' })
      control.close()
      closeTerminalQueue(f.session)
      clearSessionInputState(f.session)
    },
  )

  it.each(['resume', 'continue', 'constructor'])(
    'agy /%s releases the following question without a completion source',
    async (command) => {
      const f = fakeSession()
      f.session.engine = 'antigravity'
      // This row exercises a driver without native completion; the next table
      // covers the registered driver's resume/switch/conversation observer.
      vi.spyOn(drivers, 'engineDriver').mockReturnValue({
        ...drivers.engineDriver('antigravity'),
        terminalCommands: undefined,
      })
      const frames: any[] = []
      f.session.ws = { readyState: 1, send: (raw: string) => frames.push(JSON.parse(raw)) } as any
      driverSettles(f.session)
      setSessionPromptReady(f.session, true)
      submitTextToSession(f.session, `/${command}`, 'command')
      submitTextToSession(f.session, 'next question', 'next')
      vi.advanceTimersByTime(6000)
      expect(f.delivered()).toBe('next question')
      for (const id of ['command', 'next'])
        expect(frames.filter((frame) => frame.id === id && frame.committed)).toHaveLength(1)
    },
  )

  it.each(['resume', 'switch', 'conversation'])(
    'agy /%s waits for its native completion before the next question',
    async (command) => {
      const f = fakeSession()
      f.session.engine = 'antigravity'
      const frames: any[] = []
      f.session.ws = { readyState: 1, send: (raw: string) => frames.push(JSON.parse(raw)) } as any
      driverSettles(f.session)
      setSessionPromptReady(f.session, true)
      submitTextToSession(f.session, `/${command}`, 'command')
      submitTextToSession(f.session, 'next question', 'next')
      vi.advanceTimersByTime(6000)
      expect(f.delivered()).toBe(`/${command}`)
      expect(frames.filter((frame) => frame.id === 'command' && frame.committed)).toHaveLength(0)
      expect(settleTerminalCommand(f.session, 'resume', 'selected-native-id', Date.now(), 'command')).toBe(true)
      await vi.advanceTimersByTimeAsync(3000)
      expect(f.delivered()).toBe('next question')
      for (const id of ['command', 'next'])
        expect(frames.filter((frame) => frame.id === id && frame.committed)).toHaveLength(1)
    },
  )

  it('PTY loss rejects the active direct delivery and every queued delivery once', () => {
    const f = fakeSession()
    const frames: any[] = []
    f.session.ws = { readyState: 1, send: (raw: string) => frames.push(JSON.parse(raw)) } as any
    setSessionPromptReady(f.session, false)
    submitTextToSession(f.session, 'active', 'active')
    submitTextToSession(f.session, 'queued', 'queued')
    closeTerminalQueue(f.session)
    clearSessionInputState(f.session)
    closeTerminalQueue(f.session)
    clearSessionInputState(f.session)
    vi.advanceTimersByTime(6000)
    for (const id of ['active', 'queued'])
      expect(frames.filter((frame) => frame.id === id && (frame.committed || frame.rejected))).toEqual([
        expect.objectContaining({ rejected: true, warning: expect.any(String) }),
      ])
    expect(f.delivered()).toBe('')
  })

  it('rev59-4: agent commands and rejected turns keep history until asynchronous acceptance', () => {
    const f = fakeSession()
    pending.context = 'retained history'
    const submit = vi.fn()
    f.session.agentInput = { submit, input: () => true } as any
    submitTextToSession(f.session, '/compact', 'command')
    expect(submit.mock.calls[0]![0]).toBe('/compact')
    submit.mock.calls[0]![3]().accepted()
    expect(pending.context).toBe('retained history')
    submitTextToSession(f.session, 'rejected', 'rejected')
    expect(pending.context).toBe('retained history')
    submitTextToSession(f.session, 'accepted', 'accepted')
    expect(submit.mock.calls[2]![3]().text).toContain('retained history')
    submit.mock.calls[2]![3]().accepted()
    expect(pending.context).toBeNull()
  })

  it.each(['accepted', 'refused', 'write-failed'] as const)(
    'rev59-3: direct commands have one %s receipt and release the next send',
    async (outcome) => {
      const f = fakeSession()
      const frames: any[] = []
      f.session.ws = { readyState: 1, send: (raw: string) => frames.push(JSON.parse(raw)) } as any
      driverSettles(f.session)
      const write = f.session.pty.write.bind(f.session.pty)
      let failed = false
      f.session.pty.write = (data) => {
        if (outcome === 'write-failed' && data === '\r' && !failed) {
          failed = true
          throw new Error('closed')
        }
        write(data)
      }
      setSessionPromptReady(f.session, true)
      submitTextToSession(f.session, '/compact', 'first')
      submitTextToSession(f.session, 'next', 'next')
      await vi.advanceTimersByTimeAsync(3000)
      if (outcome !== 'write-failed') {
        expect(f.delivered()).toBe('/compact')
        if (outcome === 'accepted') expect(settleTerminalCommand(f.session, 'compact', '')).toBe(true)
        else expect(refuseTerminalCommand(f.session, 'compact', 'Nothing to compact yet')).toBe(true)
        expect(settleTerminalCommand(f.session, 'compact', '')).toBe(false)
        await vi.advanceTimersByTimeAsync(3000)
      }
      expect(frames.filter((frame) => frame.id === 'first' && (frame.committed || frame.rejected))).toEqual([
        expect.objectContaining(
          outcome === 'accepted' ? { committed: true } : { rejected: true, warning: expect.any(String) },
        ),
      ])
      expect(f.delivered()).toBe('next')
      expect(frames.filter((frame) => frame.id === 'next' && frame.committed)).toHaveLength(1)
    },
  )

  it('rev59-4: a cancelled queued turn leaves history for the next delivered message', async () => {
    const f = fakeSession()
    pending.context = '<conversation-history>User: earlier</conversation-history>'
    const control = new SessionCliControl(f.session, undefined, undefined, { holdQueue: true })
    setSessionPromptReady(f.session, true)
    control.nativeStatus('working')
    submitTextToSession(f.session, 'cancel me', 'first')
    control.action('first', 'cancel')
    expect(pending.context).toContain('earlier')
    control.nativeStatus('idle')
    submitTextToSession(f.session, 'deliver me', 'second')
    await vi.advanceTimersByTimeAsync(3000)
    expect(f.delivered()).toContain('earlier')
    // Retained until the CLI's transcript confirms receipt (`read`).
    expect(pending.context).toContain('earlier')
    control.transcript([
      {
        type: 'user',
        uuid: 'stored-second',
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: f.delivered() },
      } as any,
    ])
    expect(pending.context).toBeNull()
  })
  it('waits past a slash command for the first real message', async () => {
    const f = fakeSession()
    pending.context = '<conversation-history>\nUser: earlier\n</conversation-history>'
    await send(f.session, '/compact')
    expect(f.delivered()).not.toContain('bridge-context')
    expect(f.delivered()).toContain('/compact')
    await send(f.session, 'go on')
    expect(f.delivered().startsWith('go on')).toBe(true)
    expect(f.delivered()).toContain('User: earlier')
  })

  it('rides a message that only starts with a path', async () => {
    const f = fakeSession()
    pending.context = '<conversation-history>\nUser: earlier\n</conversation-history>'
    await send(f.session, '/home/me/notes.txt says hi')
    expect(f.delivered()).toContain('User: earlier')
  })
})
