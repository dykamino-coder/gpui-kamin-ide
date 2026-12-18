import { expect, it } from 'vitest'
import { acquireWakeSlot, wakePoolState } from './session-wake-pool'

it.each(Array.from({ length: 20 }, (_, i) => i + 1))('cancelled wake queue releases ownership, repeat %i', async () => {
  const release = await acquireWakeSlot(1)
  const controller = new AbortController()
  const cancelled = acquireWakeSlot(1, { urgent: true }, controller.signal).catch((error: unknown) => error)
  expect(wakePoolState()).toEqual({ active: 1, queued: 1 })
  controller.abort(new Error('socket disconnected'))
  expect(await cancelled).toBeInstanceOf(Error)
  expect(wakePoolState()).toEqual({ active: 1, queued: 0 })
  release()
  release()
  const nextRelease = await acquireWakeSlot(1)
  expect(wakePoolState()).toEqual({ active: 1, queued: 0 })
  nextRelease()
  expect(wakePoolState()).toEqual({ active: 0, queued: 0 })
})
