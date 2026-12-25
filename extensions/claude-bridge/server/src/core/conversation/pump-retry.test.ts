import { expect, it } from 'vitest'
import { CopyRetry } from './pump-retry'

it('waits longer after each failed copy, up to half a minute, and starts over once one succeeds', () => {
  let now = 1_000
  const retry = new CopyRetry(() => now)
  expect([retry.active, retry.wait, retry.recovered()]).toEqual([false, 0, undefined])
  expect(Array.from({ length: 7 }, () => retry.failed())).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000])
  now += 10_000
  expect([retry.active, retry.wait]).toEqual([true, 20_000])
  now += 25_000
  expect(retry.wait).toBe(0)
  expect(retry.recovered()).toBe(35_000)
  expect([retry.active, retry.wait, retry.failed()]).toEqual([false, 0, 1_000])
})
