import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliSubmissions } from './cli-submissions'
import { engineDrivers } from './engine-drivers'
import { launchPhaseOf, launchRefusal, setFirstPromptLimitForTests } from './launch-phase'
import { setSessionPromptReady } from './session-input-coordinator'
import { terminalDelivery } from './terminal-delivery'
import type { PtySession } from '../types/pty'

vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

const withPrompt = engineDrivers().filter((driver) => driver.firstPrompt)

afterEach(() => {
  setFirstPromptLimitForTests(undefined)
  vi.clearAllTimers()
  vi.useRealTimers()
})

function chat(engine: string, promptWait: () => string | undefined = () => 'its prompt has not come back yet') {
  vi.useFakeTimers()
  const frames: any[] = []
  const session = {
    id: `launch-${engine}`,
    engine,
    state: 'running',
    createdAt: new Date(),
    ws: { send: (frame: any) => frames.push(frame) },
  } as unknown as PtySession
  const queue = new CliSubmissions(
    session,
    terminalDelivery(session, promptWait),
    () => false,
    () => false,
  )
  const receipts = (id: string) => frames.filter((frame) => frame.id === id)
  return { session, queue, frames, receipts }
}

describe('the launch-phase contract of every engine driver', () => {
  it('is declared by every driver, and at least one holds messages for a first prompt', () => {
    for (const driver of engineDrivers()) {
      expect(driver.firstPrompt === null || driver.firstPrompt.limitMs > 0, driver.id).toBe(true)
      if (driver.firstPrompt) expect(driver.firstPrompt.unfinished, driver.id).toMatch(/^Not sent: /)
    }
    expect(withPrompt.length).toBeGreaterThan(0)
  })

  it.each(withPrompt.map((driver) => [driver.id, driver] as const))(
    '%s: a message held for a first prompt that never comes goes back once, at the limit',
    async (id, driver) => {
      const f = chat(id)
      const { limitMs, unfinished } = driver.firstPrompt!
      f.queue.submit('held', 'first text')
      await vi.advanceTimersByTimeAsync(limitMs - 500)
      // Still waiting, with the reason: nothing was refused before the limit.
      expect(f.receipts('held').at(-1)).toMatchObject({ state: 'queued' })
      expect(f.receipts('held').some((frame) => frame.rejected)).toBe(false)
      await vi.advanceTimersByTimeAsync(1000)
      const refused = f.receipts('held').filter((frame) => frame.rejected)
      expect(refused).toEqual([
        expect.objectContaining({ text: 'first text', state: 'cancelled', cancelable: false, warning: unfinished }),
      ])
      await vi.advanceTimersByTimeAsync(limitMs * 3)
      expect(f.receipts('held').filter((frame) => frame.rejected)).toHaveLength(1)
      // The next message is told at once.
      f.queue.submit('next', 'second text')
      expect(f.receipts('next').at(-1)).toMatchObject({ rejected: true, warning: unfinished })
      f.queue.close()
    },
  )

  it.each(withPrompt.map((driver) => [driver.id, driver] as const))(
    '%s: after the first prompt no wait of the running chat is bounded by the launch',
    async (id, driver) => {
      const f = chat(id)
      // The first prompt as the session's input coordinator observes it (the
      // signal every driver feeds), then a wait of the running chat: the prompt
      // is gone again (a turn, a dialog, a token refresh).
      setSessionPromptReady(f.session, true)
      setSessionPromptReady(f.session, false)
      expect(launchPhaseOf(f.session)).toEqual({ phase: 'ready' })
      f.queue.submit('running', 'text during a token refresh')
      await vi.advanceTimersByTimeAsync(driver.firstPrompt!.limitMs * 10)
      expect(launchRefusal(f.session)).toBeUndefined()
      expect(f.receipts('running').some((frame) => frame.rejected)).toBe(false)
      expect(f.receipts('running').at(-1)).toMatchObject({ state: 'queued' })
      f.queue.close()
    },
  )

  it('holds nothing against a driver without a first prompt', () => {
    const without = engineDrivers().find((driver) => driver.firstPrompt === null)
    if (!without) return
    const f = chat(without.id)
    f.queue.submit('held', 'text')
    vi.advanceTimersByTime(600_000)
    expect(f.receipts('held').some((frame) => frame.rejected)).toBe(false)
    f.queue.close()
  })
})
