import { expect, it } from 'vitest'
import { logClock, logClockMs, logMoment } from './log-clock'

it('writes the local time of a log line, with milliseconds where asked', () => {
  const at = new Date(2026, 0, 2, 9, 5, 2, 41).getTime()
  expect([logClock(at), logClockMs(at)]).toEqual(['09:05:02', '09:05:02.041'])
})

it('names the day of a line that is not of today', () => {
  const now = new Date(2027, 0, 1, 0, 30).getTime()
  expect(logMoment(new Date(2027, 0, 1, 0, 5, 2).getTime(), now)).toBe('00:05:02')
  expect(logMoment(new Date(2026, 11, 31, 23, 59, 1).getTime(), now)).toBe('Dec 31 23:59:01')
  expect(logMoment(new Date(2026, 0, 1, 0, 5, 2).getTime(), now)).toBe('Jan 1 00:05:02')
})
