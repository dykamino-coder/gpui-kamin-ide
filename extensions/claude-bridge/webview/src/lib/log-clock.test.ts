import { expect, it } from 'vitest'
import { logClock, logClockMs } from './log-clock'

it('writes the local time of a log line, with milliseconds where asked', () => {
  const at = new Date(2026, 0, 2, 9, 5, 2, 41).getTime()
  expect([logClock(at), logClockMs(at)]).toEqual(['09:05:02', '09:05:02.041'])
})
