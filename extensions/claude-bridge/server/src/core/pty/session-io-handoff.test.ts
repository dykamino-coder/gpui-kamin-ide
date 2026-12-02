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
