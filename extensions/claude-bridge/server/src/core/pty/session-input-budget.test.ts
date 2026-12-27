// Every input of a session waits inside Bridge under one budget of messages and
// bytes. Beyond it the sender is told why and gets the message back; nothing is
// held silently while the CLI's prompt does not come.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { clearSessionInputState, setSessionPromptReady } from './session-input-coordinator'
import { submitTextToSession, writeInputToSession } from './session-io'
import { INPUT_BUDGET } from './session-input-budget'
import { hibernationBlocker } from './session-hibernation'
import { sessionDeadline } from './session-policy'
import { sessionWork } from './session-work'
import { MAX_DRAFT_BYTES } from '@kamin/bridge-contracts/workspace-draft'
import type { PtySession } from '../types/pty'

function fakeSession(promptReady: boolean) {
  const writes: string[] = []
  const frames: Array<Record<string, unknown>> = []
  let echo: ((data: string) => void) | null = null
  const session = {
    id: 'budget-session',
    state: 'running',
    pty: {
      write: (data: string) => writes.push(data),
      onData: (callback: (data: string) => void) => {
        echo = callback
        return { dispose: () => (echo = null) }
      },
    },
    ws: { readyState: 1, bufferedAmount: 0, send: (raw: string) => frames.push(JSON.parse(raw)) },
    lastActivityAt: new Date(),
    detachedAt: null,
    childSessions: [],
    pendingElicitations: new Map(),
  } as unknown as PtySession
  if (promptReady) setSessionPromptReady(session, true)
  const receipt = (id: string) => frames.filter((f) => f.type === 'session:submission' && f.id === id).at(-1)
  return { session, writes, frames, receipt, echo: (data: string) => echo?.(data) }
}

const sessions: PtySession[] = []
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  for (const session of sessions.splice(0)) clearSessionInputState(session)
  vi.useRealTimers()
})

describe('session input budget', () => {
  it('refuses a message beyond the message budget with the reason, and takes it once room is free', () => {
    // The CLI never shows its first prompt: every message waits in Bridge.
    const f = fakeSession(false)
    sessions.push(f.session)
    for (let i = 0; i < INPUT_BUDGET.messages; i++) submitTextToSession(f.session, `m${i}`, `id-${i}`)
    for (let i = 0; i < INPUT_BUDGET.messages; i++) expect(f.receipt(`id-${i}`)?.rejected).toBeUndefined()
    submitTextToSession(f.session, 'one too many', 'over')
    expect(f.receipt('over')).toMatchObject({ state: 'cancelled', rejected: true, text: 'one too many' })
    expect(String(f.receipt('over')?.warning)).toMatch(/^Not sent: \d+ messages already wait/)
    // A repeated frame of an accepted message is not a new reservation.
    submitTextToSession(f.session, 'm0', 'id-0')
    expect(f.receipt('id-0')?.rejected).toBeUndefined()
    submitTextToSession(f.session, 'later', 'later')
    expect(f.receipt('later')?.rejected).toBe(true)
    // A settled message frees its place.
    writeInputToSession(f.session, '\x03') // Ctrl+C drops what waits: each sender is told
    expect(f.receipt('id-1')).toMatchObject({ rejected: true })
    submitTextToSession(f.session, 'after the room is free', 'free')
    expect(f.receipt('free')?.rejected).toBeUndefined()
  })

  it('counts as work of the session until the message left Bridge, then wakes the idle policies once', () => {
    const f = fakeSession(false)
    sessions.push(f.session)
    let checks = 0
    const stop = sessionDeadline(f.session.id, 'test', () => void checks++)
    vi.advanceTimersByTime(1)
    expect(sessionWork(f.session)).toBeUndefined()
    submitTextToSession(f.session, 'one', 'one')
    submitTextToSession(f.session, 'two', 'two')
    vi.advanceTimersByTime(1)
    expect(sessionWork(f.session)).toBe('submission')
    expect(hibernationBlocker(f.session, Date.now(), 0)).toBe('submission')
    checks = 0
    writeInputToSession(f.session, '\x03')
    vi.advanceTimersByTime(1)
    expect(sessionWork(f.session)).toBeUndefined()
    expect(checks).toBe(1)
    stop()
  })

  it('refuses a message that would exceed the byte budget, whatever the count', () => {
    const f = fakeSession(false)
    sessions.push(f.session)
    f.session.settingsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'input-budget-'))
    onTestFinished(() => fs.rmSync(f.session.settingsDir, { recursive: true, force: true }))
    submitTextToSession(f.session, 'x'.repeat(INPUT_BUDGET.bytes - 10), 'big')
    expect(f.receipt('big')?.rejected).toBeUndefined()
    submitTextToSession(f.session, 'y'.repeat(11), 'small')
    expect(f.receipt('small')).toMatchObject({ rejected: true, text: 'y'.repeat(11) })
    expect(String(f.receipt('small')?.warning)).toMatch(/^Not sent: .*MiB/)
  })

  it('takes no message a draft could not hold, so a refused one always goes back to its draft', () => {
    expect(MAX_DRAFT_BYTES).toBeGreaterThanOrEqual(INPUT_BUDGET.bytes)
  })

  it('refuses typed input beyond the byte budget while a message is being typed, and says so', () => {
    const f = fakeSession(true)
    sessions.push(f.session)
    submitTextToSession(f.session, 'in flight', 'active')
    // Keys typed meanwhile wait until the paste is done.
    expect(writeInputToSession(f.session, 'k'.repeat(INPUT_BUDGET.bytes - 100))).toBe(true)
    expect(writeInputToSession(f.session, 'k'.repeat(200))).toBe(false)
    const refusal = f.frames.find((frame) => frame.type === 'session:error')
    expect(refusal).toMatchObject({ fatal: false })
    expect(String(refusal?.error)).toMatch(/^Not sent: /)
    // Once the held keys reach the CLI, their bytes are free again.
    vi.advanceTimersByTime(50)
    f.echo('in flight')
    vi.advanceTimersByTime(2000)
    expect(writeInputToSession(f.session, 'k'.repeat(200))).toBe(true)
  })
})
