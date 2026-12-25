import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { engineDrivers } from './engine-drivers'
import { resendCompaction } from './compaction-progress'
import { attachClaudeCommandReceipts } from './claude-command-receipts'
import { TerminalInputScreen } from './terminal-input-screen'
import { claudeInputGrammar } from './claude-input-grammar'
import { ANTIGRAVITY_COMMAND_OPERATIONS } from '@kamin/bridge-contracts/antigravity-chat-commands'

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const delivery = vi.hoisted(() => ({ fail: false }))
const markers = vi.hoisted(() => [] as unknown[])
vi.mock('./session-io', () => ({
  sendToClient: (_ws: unknown, msg: Record<string, unknown>) => {
    if (msg.type === 'streaming:entry') {
      markers.push(msg.entry)
      return true
    }
    if (delivery.fail) {
      delivery.fail = false
      throw new Error('delivery interrupted')
    }
    sent.push(msg)
    return true
  },
}))

import type { PtySession } from '../types/pty'
import {
  driverSettles,
  cancelTerminalCommand,
  awaitTerminalCommandHistory,
  settleTerminalCommandHistory,
  hasPendingTerminalCommand,
  replayTerminalCommandReceipts,
  refuseTerminalCommand,
  untrackTerminalCommand,
  sessionStartCommand,
  settleTerminalCommand,
  trackTerminalCommand,
  closeTerminalCommands,
  latchTerminalCommandOutcome,
} from './terminal-command-receipts'
import { REPORT_GRACE_MS, terminalCommandPromptReady } from './terminal-command-prompt'

const A = '0b6e1f1c-5a8a-4c4e-9d43-3f6a3c1f2b10'
const B = '7d2c9e40-1f3b-4a55-8e61-2c9b0d4e6f71'
const session = (): PtySession => ({ id: 's1', ws: null }) as unknown as PtySession
it('does not wait for SessionStart when /resume only opens the native picker', () => {
  const s = session()
  expect(sessionStartCommand('/resume', s)).toBeUndefined()
  trackTerminalCommand(s, 'picker', '/resume', Date.now())
  expect(settleTerminalCommand(s, 'resume', A)).toBe(false)
  expect(sessionStartCommand(`/resume ${A}`, s)).toEqual({ source: 'resume', target: A })
})
const settledIds = () => sent.map((msg) => msg.id)

describe('terminal command receipts', () => {
  // RPC drivers correlate their responses by JSON-RPC id, not this terminal observer.
  it.each(['claude', 'antigravity'] as const)(
    '%s rejects an older completion after a second request to the same conversation',
    (engine) => {
      const s = session()
      s.engine = engine
      driverSettles(s)
      const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
      try {
        trackTerminalCommand(s, 'first', '/compact', 1)
        refuseTerminalCommand(s, 'compact', 'cancelled', 'first')
        clock.mockReturnValue(2000)
        trackTerminalCommand(s, 'second', '/compact', 2)
        sent.length = 0
        settleTerminalCommand(s, 'compact', A, 1000)
        settleTerminalCommand(s, 'compact', A, 2000, 'first')
        expect(sent).toEqual([])
        expect(hasPendingTerminalCommand(s)).toBe(true)
        settleTerminalCommand(s, 'compact', A, 2000, 'second')
        settleTerminalCommand(s, 'compact', A, 2000, 'second')
        expect(settledIds()).toEqual(['second'])
        expect(hasPendingTerminalCommand(s)).toBe(false)
      } finally {
        clock.mockRestore()
      }
    },
  )
  it('retains a proven commit when pointer publication fails and the session stops', () => {
    const s = session()
    s.engine = 'antigravity'
    driverSettles(s)
    trackTerminalCommand(s, 'rewind', '/rewind', 1)
    latchTerminalCommandOutcome(s, 'rewind', { committed: true })
    closeTerminalCommands(s)
    expect(sent).toContainEqual(expect.objectContaining({ id: 'rewind', committed: true }))
    expect(hasPendingTerminalCommand(s)).toBe(false)
  })
  beforeEach(() => {
    sent.length = 0
    delivery.fail = false
    markers.length = 0
  })

  it.each(['claude', 'antigravity'] as const)(
    '%s brackets only the delivered compact and replays it while active',
    (engine) => {
      const s = session()
      s.engine = engine
      driverSettles(s)
      trackTerminalCommand(s, 'compact', '/compact', 1)
      resendCompaction(s)
      expect(markers).toEqual([
        expect.objectContaining({ __compaction: true, __streaming: true }),
        expect.objectContaining({ __compaction: true, __streaming: true }),
      ])
      refuseTerminalCommand(s, 'compact', 'Nothing to compact yet')
      resendCompaction(s)
      expect(markers).toHaveLength(3)
      expect(markers[2]).toMatchObject({ __compaction: true, __streaming: false, message: { content: [] } })
      trackTerminalCommand(s, 'second', '/compact', 2)
      closeTerminalCommands(s)
      expect(markers).toHaveLength(5)
      expect(markers[4]).toMatchObject({ __streaming: false })
    },
  )

  it('stops displaying progress after a lost completion without inventing a receipt', () => {
    vi.useFakeTimers()
    try {
      const s = session()
      driverSettles(s)
      trackTerminalCommand(s, 'manual', '/compact', 1)
      vi.advanceTimersByTime(15 * 60_000)
      resendCompaction(s)
      expect(markers).toMatchObject([{ __streaming: true }, { __streaming: false }])
      expect(sent).toEqual([])
      expect(settleTerminalCommand(s, 'compact', A)).toBe(true)
      expect(markers).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['commit', 'refusal', 'cancel'] as const)(
    'retains the same %s across failed publication and two client replays',
    (result) => {
      const s = session()
      driverSettles(s)
      trackTerminalCommand(s, 'same-id', '/compact', 1)
      const complete = () =>
        result === 'commit'
          ? settleTerminalCommand(s, 'compact', A)
          : result === 'refusal'
            ? refuseTerminalCommand(s, 'compact', 'CLI did not confirm')
            : cancelTerminalCommand(s, 'compact')
      delivery.fail = true
      expect(complete).toThrow('delivery interrupted')
      expect(hasPendingTerminalCommand(s)).toBe(true)
      const snapshot = () => {
        sent.length = 0
        replayTerminalCommandReceipts(s)
        return [...sent]
      }
      const first = snapshot()
      expect(first).toHaveLength(1)
      // An opposite late signal cannot change the latched outcome.
      settleTerminalCommand(s, 'compact', A)
      expect(hasPendingTerminalCommand(s)).toBe(false)
      expect(snapshot()).toEqual(first)
      expect(snapshot()).toEqual(first)
      const other = session()
      trackTerminalCommand(other, 'same-id', '/compact', 2)
      refuseTerminalCommand(other, 'compact', 'other session')
      expect(snapshot()).toEqual(first)
    },
  )

  it('parses only commands whose completion SessionStart reports', () => {
    expect(sessionStartCommand(`/resume ${A}`)).toEqual({ source: 'resume', target: A })
    expect(sessionStartCommand(`/resume ${A}\n\n<context>`)).toEqual({ source: 'resume', target: A })
    expect(sessionStartCommand('/resume my old chat')).toEqual({ source: 'resume' })
    expect(sessionStartCommand('/clear')).toEqual({ source: 'clear' })
    expect(sessionStartCommand('/model opus')).toBeUndefined()
    expect(sessionStartCommand('/tmp/a.png')).toBeUndefined()
  })

  it('settles /resume only by the conversation it asked for, as a committed receipt', () => {
    const s = session()
    trackTerminalCommand(s, 'r1', `/resume ${A}`, 10)
    settleTerminalCommand(s, 'startup', A)
    settleTerminalCommand(s, 'clear', A)
    settleTerminalCommand(s, 'resume', B)
    expect(sent).toEqual([])
    settleTerminalCommand(s, 'resume', A.toUpperCase())
    expect(sent).toEqual([
      {
        type: 'session:submission',
        sessionId: 's1',
        id: 'r1',
        text: `/resume ${A}`,
        state: 'fallback',
        cancelable: false,
        actions: [],
        committed: true,
        createdAt: 10,
      },
    ])
    settleTerminalCommand(s, 'resume', A)
    expect(sent).toHaveLength(1)
  })

  it('settles the newest matching delivery before the event, not an older refusal', () => {
    const s = session()
    trackTerminalCommand(s, 'clear', '/clear', 1)
    trackTerminalCommand(s, 'r1', `/resume ${A}`, 2)
    trackTerminalCommand(s, 'r2', `/resume ${A}`, 3)
    settleTerminalCommand(s, 'resume', A)
    expect(settledIds()).toEqual(['r2'])
    settleTerminalCommand(s, 'clear', B)
    settleTerminalCommand(s, 'resume', A)
    expect(settledIds()).toEqual(['r2', 'clear', 'r1'])
  })

  it.each(
    engineDrivers().flatMap((driver) =>
      ['resume', 'continue', 'clear', 'reset', 'new', 'compact', 'rewind', 'constructor', 'toString', 'unknown'].map(
        (command) => [driver, command] as const,
      ),
    ),
  )('%s declares the completion source for /%s or creates no expectation', (driver, command) => {
    const s = session()
    s.engine = driver.id
    driverSettles(s)
    trackTerminalCommand(s, 'test', `/${command}`, 1)
    const declared =
      Object.hasOwn(driver.terminalCommands ?? {}, command.toLowerCase()) &&
      !driver.terminalCommandRequiresArgument?.includes(command)
    expect(!!sessionStartCommand(`/${command}`, s)).toBe(declared)
    expect(hasPendingTerminalCommand(s)).toBe(declared)
  })

  it('a refused compact and a successful compact receive their own outcome once', () => {
    const s = session()
    trackTerminalCommand(s, 'empty', '/compact', 1)
    expect(refuseTerminalCommand(s, 'compact', 'Not enough messages to compact.')).toBe(true)
    trackTerminalCommand(s, 'full', '/compact', 2)
    expect(settleTerminalCommand(s, 'compact', A)).toBe(true)
    expect(settleTerminalCommand(s, 'compact', A)).toBe(false)
    expect(sent).toEqual([
      expect.objectContaining({ id: 'empty', rejected: true }),
      expect.objectContaining({ id: 'full', committed: true }),
    ])
  })

  it('Claude PTY refusal closes its delivery before the next successful compact', async () => {
    const s = session()
    let output: (data: string) => void = () => {}
    let exit: () => void = () => {}
    s.pty = {
      cols: 120,
      rows: 40,
      onData: (cb: typeof output) => {
        output = cb
        return { dispose() {} }
      },
      onExit: (cb: typeof exit) => {
        exit = cb
        return { dispose() {} }
      },
    } as any
    const screen = new TerminalInputScreen(claudeInputGrammar)
    output = (data) => screen.output(data)
    attachClaudeCommandReceipts(s, screen)
    try {
      trackTerminalCommand(s, 'empty', '/compact', 1)
      // Native Claude paint: NBSP after the gutter and a split cursor footer.
      output('\x1b[H\x1b[38;5;246m  ⎿  \x1b[39mNot enough messages to compact.\x1b[K\r\n')
      output('\x1b[40;1H\x1b[37;')
      output('3H')
      await expect.poll(() => sent).toEqual([expect.objectContaining({ id: 'empty', rejected: true })])
      expect(hasPendingTerminalCommand(s)).toBe(false)
      trackTerminalCommand(s, 'full', '/compact', 2)
      // Readiness may precede the asynchronous SessionStart hook on success.
      terminalCommandPromptReady(s, 'idle', () => false)
      expect(settleTerminalCommand(s, 'compact', A)).toBe(true)
      expect(sent).toEqual([
        expect.objectContaining({ id: 'empty', rejected: true }),
        expect.objectContaining({ id: 'full', committed: true }),
      ])
    } finally {
      exit()
    }
  })

  it('a command without a refusal notification closes on a fresh ready prompt', () => {
    vi.useFakeTimers()
    try {
      const s = session()
      driverSettles(s)
      trackTerminalCommand(s, 'picker', '/resume old chat', 1)
      terminalCommandPromptReady(s, 'idle', () => false)
      terminalCommandPromptReady(s, 'idle', () => false)
      expect(sent).toEqual([])
      vi.advanceTimersByTime(REPORT_GRACE_MS)
      expect(hasPendingTerminalCommand(s)).toBe(false)
      expect(sent).toEqual([expect.objectContaining({ id: 'picker', rejected: true })])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a /clear whose report comes after the prompt is a completed one', () => {
    vi.useFakeTimers()
    try {
      const s = session()
      trackTerminalCommand(s, 'clear', '/clear', 1)
      terminalCommandPromptReady(s, 'idle', () => false)
      vi.advanceTimersByTime(REPORT_GRACE_MS - 1)
      expect(settleTerminalCommand(s, 'clear', B)).toBe(true)
      vi.advanceTimersByTime(REPORT_GRACE_MS)
      expect(sent).toEqual([expect.objectContaining({ id: 'clear', committed: true })])
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['idle', 'done', 'error'] as const)(
    'a /compact the CLI ended as %s without a report frees the chat',
    (state) => {
      vi.useFakeTimers()
      try {
        const s = session()
        driverSettles(s)
        let working = false
        const report = (state: 'working' | 'idle' | 'done' | 'error') => {
          working = state === 'working'
          terminalCommandPromptReady(s, state, () => working)
        }
        trackTerminalCommand(s, 'compact', '/compact', 1)
        // The end of the turn before it, then a compaction longer than the grace.
        report('done')
        report('working')
        vi.advanceTimersByTime(10 * REPORT_GRACE_MS)
        expect(hasPendingTerminalCommand(s)).toBe(true)
        report(state)
        vi.advanceTimersByTime(REPORT_GRACE_MS)
        expect(hasPendingTerminalCommand(s)).toBe(false)
        expect(sent).toEqual([expect.objectContaining({ id: 'compact', rejected: true })])
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('never applies an event to a delivery sent after that event', () => {
    const s = session()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
    try {
      trackTerminalCommand(s, 'before', '/compact', 1)
      clock.mockReturnValue(300)
      trackTerminalCommand(s, 'after', '/compact', 2)
      expect(settleTerminalCommand(s, 'compact', A, 200)).toBe(true)
      expect(settledIds()).toEqual(['before'])
    } finally {
      clock.mockRestore()
    }
  })

  it('PTY loss reports a delivered command as uncertain once, without claiming it was not sent', () => {
    const s = session()
    driverSettles(s)
    trackTerminalCommand(s, 'pending', '/compact', 1)
    closeTerminalCommands(s)
    closeTerminalCommands(s)
    expect(hasPendingTerminalCommand(s)).toBe(false)
    expect(sent).toEqual([expect.objectContaining({ id: 'pending', state: 'uncertain', warning: expect.any(String) })])
    expect(sent[0]).not.toHaveProperty('rejected')
  })

  it('ignores ordinary messages and replays completions on reattach', () => {
    const s = session()
    trackTerminalCommand(s, 'p', 'hello there', 1)
    trackTerminalCommand(s, 'm', '/model opus', 1)
    trackTerminalCommand(s, 'c', '/compact', 1)
    settleTerminalCommand(s, 'compact', A)
    expect(settledIds()).toEqual(['c'])
    replayTerminalCommandReceipts(s)
    expect(settledIds()).toEqual(['c', 'c'])
    replayTerminalCommandReceipts(session())
    expect(sent).toHaveLength(2)
  })

  it('serializes only drivers that own a completion observer', () => {
    const native = session()
    trackTerminalCommand(native, 'empty', '/compact', 1)
    expect(hasPendingTerminalCommand(native)).toBe(false)
    const observed = session()
    driverSettles(observed)
    trackTerminalCommand(observed, 'compact', '/compact', 1)
    expect(hasPendingTerminalCommand(observed)).toBe(true)
    settleTerminalCommand(observed, 'compact', A)
    expect(hasPendingTerminalCommand(observed)).toBe(false)
  })

  it('tracks /rewind only in a chat whose driver settles it', () => {
    const claude = session()
    expect(sessionStartCommand('/rewind', claude)).toBeUndefined()
    const agy = session()
    agy.engine = 'antigravity'
    driverSettles(agy)
    trackTerminalCommand(agy, 'rw', '/rewind', 1)
    trackTerminalCommand(agy, 'gone', '/rewind', 2)
    untrackTerminalCommand(agy, 'gone')
    settleTerminalCommand(agy, 'rewind', A)
    settleTerminalCommand(agy, 'rewind', A)
    expect(settledIds()).toEqual(['rw'])
  })

  it.each(['other conversation', 'selected conversation', 'session ended'])(
    'a selected rewind waits for native history: %s',
    (event) => {
      const s = session()
      s.engine = 'antigravity'
      driverSettles(s)
      trackTerminalCommand(s, 'rw', '/rewind', 1)
      expect(hasPendingTerminalCommand(s)).toBe(true)
      awaitTerminalCommandHistory(s, 'rewind', A)
      expect(hasPendingTerminalCommand(s)).toBe(false)
      expect(sent).toEqual([])
      // A later picker must not steal the selected command's native receipt.
      trackTerminalCommand(s, 'later', '/rewind', 2)
      if (event === 'session ended') closeTerminalCommands(s)
      else settleTerminalCommandHistory(s, 'rewind', event === 'selected conversation' ? A : B)
      expect(sent).toEqual(
        event === 'session ended'
          ? [
              expect.objectContaining({ id: 'rw', state: 'uncertain' }),
              expect.objectContaining({ id: 'later', state: 'uncertain' }),
            ]
          : event === 'selected conversation'
            ? [expect.objectContaining({ id: 'rw', committed: true })]
            : [],
      )
    },
  )

  it.each(
    ANTIGRAVITY_COMMAND_OPERATIONS.flatMap((operation) =>
      operation.spellings.flatMap((spelling) =>
        ['selection', 'escape', 'repeat'].map((event) => ({ operation, spelling, event })),
      ),
    ),
  )('catalog /$spelling $event owns its native outcome', ({ operation, spelling, event }) => {
    const s = session()
    s.engine = 'antigravity'
    driverSettles(s)
    trackTerminalCommand(s, 'first', `/${spelling}`, 1)
    expect(sessionStartCommand(`/${spelling}`, s)?.source).toBe(operation.completion)
    if (!operation.completion) {
      expect(hasPendingTerminalCommand(s)).toBe(false)
      expect(sent).toEqual([])
      return
    }
    const source = operation.completion
    if (event === 'repeat') {
      awaitTerminalCommandHistory(s, source, A, 'first')
      trackTerminalCommand(s, 'second', `/${spelling}`, 2)
      expect(cancelTerminalCommand(s, source)).toBe(true)
      expect(sent).toEqual([expect.objectContaining({ id: 'second', cancelled: true })])
      expect(hasPendingTerminalCommand(s)).toBe(false)
      settleTerminalCommandHistory(s, source, A)
    } else if (event === 'escape') cancelTerminalCommand(s, source, 'first')
    else settleTerminalCommand(s, source, A)
    expect(hasPendingTerminalCommand(s)).toBe(false)
    expect(sent.filter((item) => item.id === 'first')).toEqual([
      expect.objectContaining(event === 'escape' ? { cancelled: true } : { committed: true }),
    ])
    expect(cancelTerminalCommand(s, source)).toBe(false)
    expect(settleTerminalCommand(s, source, A)).toBe(false)
  })
})
