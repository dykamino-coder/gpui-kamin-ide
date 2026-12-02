// The first turn of an engine that joined a conversation carries the history
// as a hidden block. A slash command typed first goes to the CLI, not to the
// model: with the block after it, agy took "/compact" plus the history for a
// prompt and ran a turn (live 02.12). The block waits for the next message.
import 'reflect-metadata'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const pending = vi.hoisted(() => ({ context: null as string | null }))
vi.mock('../conversation/conversation', async (actual) => ({
  ...(await actual<object>()),
  takeTurnContext: () => {
    const text = pending.context
    pending.context = null
    return text
  },
  peekTurnContext: () => pending.context,
  acknowledgeTurnContext: (_ref: unknown, text: string) => {
    if (pending.context === text) pending.context = null
  },
}))

import { submitTextToSession } from './session-io'
import { setSessionPromptReady } from './session-input-coordinator'
import { SessionCliControl } from './session-cli-control'
import type { PtySession } from './types'
import { driverSettles, refuseTerminalCommand, settleTerminalCommand } from './terminal-command-receipts'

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

function send(session: PtySession, text: string): void {
  setSessionPromptReady(session, true)
  submitTextToSession(session, text)
  vi.advanceTimersByTime(3000)
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  pending.context = null
})

describe('the history block of a joining engine', () => {
  it('rev59-4: agent commands and rejected turns keep history until asynchronous acceptance', () => {
    const f = fakeSession()
    pending.context = 'retained history'
    const submit = vi.fn()
    f.session.agentInput = { submit, input: () => true } as any
    submitTextToSession(f.session, '/compact', 'command')
    expect(submit.mock.calls[0]![0]).toBe('/compact')
    submit.mock.calls[0]![3]()
    expect(pending.context).toBe('retained history')
    submitTextToSession(f.session, 'rejected', 'rejected')
    expect(pending.context).toBe('retained history')
    submitTextToSession(f.session, 'accepted', 'accepted')
    expect(submit.mock.calls[2]![0]).toContain('retained history')
    submit.mock.calls[2]![3]()
    expect(pending.context).toBeNull()
  })

  it.each(['accepted', 'refused', 'write-failed'] as const)(
    'rev59-3: direct commands have one %s receipt and release the next send',
    (outcome) => {
      const f = fakeSession()
      const frames: any[] = []
      f.session.ws = { readyState: 1, send: (raw: string) => frames.push(JSON.parse(raw)) } as any
      driverSettles(f.session, { 'plugin:compact': 'compact' })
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
      submitTextToSession(f.session, '/plugin:compact', 'first')
      submitTextToSession(f.session, 'next', 'next')
      vi.advanceTimersByTime(3000)
      if (outcome !== 'write-failed') {
        expect(f.delivered()).toBe('/plugin:compact')
        if (outcome === 'accepted') expect(settleTerminalCommand(f.session, 'compact', '')).toBe(true)
        else expect(refuseTerminalCommand(f.session, 'compact', 'Nothing to compact yet')).toBe(true)
        expect(settleTerminalCommand(f.session, 'compact', '')).toBe(false)
        vi.advanceTimersByTime(3000)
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

  it('rev59-4: a cancelled queued turn leaves history for the next delivered message', () => {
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
    vi.advanceTimersByTime(3000)
    expect(f.delivered()).toContain('earlier')
    expect(pending.context).toBeNull()
  })
  it('waits past a slash command for the first real message', () => {
    const f = fakeSession()
    pending.context = '<conversation-history>\nUser: earlier\n</conversation-history>'
    send(f.session, '/compact')
    expect(f.delivered()).not.toContain('bridge-context')
    expect(f.delivered()).toContain('/compact')
    send(f.session, 'go on')
    expect(f.delivered().startsWith('go on')).toBe(true)
    expect(f.delivered()).toContain('User: earlier')
  })

  it('rides a message that only starts with a path', () => {
    const f = fakeSession()
    pending.context = '<conversation-history>\nUser: earlier\n</conversation-history>'
    send(f.session, '/home/me/notes.txt says hi')
    expect(f.delivered()).toContain('User: earlier')
  })
})
