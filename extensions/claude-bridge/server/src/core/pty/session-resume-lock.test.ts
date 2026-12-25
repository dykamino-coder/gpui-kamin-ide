import { describe, expect, it } from 'vitest'
import { acquireResumeLock } from './session-resume-lock'

describe('resume ownership', () => {
  it.each(Array.from({ length: 20 }, (_, i) => i))('accepts owner release while the waiter starts (%i)', async () => {
    const locks = new Map<string, Promise<void>>()
    const signal = new AbortController().signal
    const releaseOwner = await acquireResumeLock(locks, 'conversation', signal)
    const waiting = acquireResumeLock(locks, 'conversation', signal)
    releaseOwner()
    const releaseWaiter = await waiting
    expect(locks.size).toBe(1)
    releaseWaiter()
    expect(locks.size).toBe(0)
  })

  it('does not release another owner when the waiter is cancelled', async () => {
    const locks = new Map<string, Promise<void>>()
    const controller = new AbortController()
    const releaseOwner = await acquireResumeLock(locks, 'conversation', controller.signal)
    const waiter = new AbortController()
    const waiting = acquireResumeLock(locks, 'conversation', waiter.signal)
    waiter.abort(new Error('cancelled'))
    await expect(waiting).rejects.toThrow('cancelled')
    expect(locks.size).toBe(1)
    releaseOwner()
    expect(locks.size).toBe(0)
  })
})
