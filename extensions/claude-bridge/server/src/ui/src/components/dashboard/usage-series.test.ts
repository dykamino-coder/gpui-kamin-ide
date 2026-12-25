import { afterEach, expect, it, vi } from 'vitest'
import { nearestIndex, niceScale, smoothPath } from './chart-scale'
import { slotLabel, usageSeries, usageSlots } from './usage-series'

const zone = process.env.TZ
afterEach(() => {
  vi.unstubAllEnvs()
  expect(process.env.TZ).toBe(zone)
})
const NOW = new Date('2026-03-01T00:30:00Z')
const point = (userName: string, period: string, inputTokens: number, outputTokens = 0) => ({
  userName,
  period,
  requests: 1,
  inputTokens,
  outputTokens,
})

it.each(['America/Los_Angeles', 'UTC', 'Asia/Tokyo'])('a day of the week keeps its name for a reader in %s', (tz) => {
  vi.stubEnv('TZ', tz)
  // 1 March 2026 is a Sunday.
  expect(usageSlots('weekly', NOW).map((slot) => slotLabel(slot, 'weekly'))).toEqual([
    'Mon',
    'Tue',
    'Wed',
    'Thu',
    'Fri',
    'Sat',
    'Sun',
  ])
})

it('names the slots of every period as the server does, oldest first', () => {
  const ends = (slots: string[]) => [slots.length, slots[0], slots.at(-1)]
  expect(ends(usageSlots('daily', NOW))).toEqual([24, '2026-02-28 01', '2026-03-01 00'])
  expect(ends(usageSlots('weekly', NOW))).toEqual([7, '2026-02-23', '2026-03-01'])
  expect(ends(usageSlots('monthly', NOW))).toEqual([30, '2026-01-31', '2026-03-01'])
  expect(usageSlots('yearly', new Date('2026-03-31T23:00:00Z'))).toEqual(
    ['04', '05', '06', '07', '08', '09', '10', '11', '12']
      .map((m) => `2025-${m}`)
      .concat('2026-01', '2026-02', '2026-03'),
  )
})

it('shows an hour in the time of the reader, and a date as the server has it', () => {
  vi.stubEnv('TZ', 'Asia/Tokyo')
  expect(slotLabel('2026-02-28 20', 'daily')).toBe('05:00')
  expect(slotLabel('2026-03-01', 'monthly')).toBe('Mar 1')
  expect(slotLabel('2025-07', 'yearly')).toBe("Jul '25")
})

it('sums the engines of one person and leaves out slots that are not shown', () => {
  const series = usageSeries(
    [point('ann', 'a', 1, 2), point('ann', 'a', 10), point('bob', 'b', 5), point('ann', 'gone', 99)],
    ['a', 'b'],
  )
  expect(series.map((s) => [s.userName, s.values])).toEqual([
    ['ann', [13, 0]],
    ['bob', [0, 5]],
  ])
})

it('keeps the highest value under the top mark and the line above the floor', () => {
  for (const max of [1, 7, 99, 100, 12_345, 4_000_000]) expect(niceScale(max).at(-1)).toBeGreaterThan(max)
  expect(niceScale(0)).toEqual([0])
  const path = smoothPath(
    [
      { x: 0, y: 100 },
      { x: 10, y: 0 },
      { x: 20, y: 100 },
      { x: 30, y: 100 },
    ],
    100,
  )
  const heights = [...path.matchAll(/,(-?[\d.]+)/g)].map((m) => Number(m[1]))
  expect(Math.max(...heights)).toBeLessThanOrEqual(100)
  expect(smoothPath([], 100)).toBe('')
  expect(nearestIndex([0, 10, 20], 14)).toBe(1)
})
