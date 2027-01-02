/** The local time of a log line: 09:05:02. */
export function logClock(ts: number): string {
  const d = new Date(ts)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((part) => String(part).padStart(2, '0')).join(':')
}

/** The same with the day before it when that is not today: Dec 31 09:05:02. */
export function logMoment(ts: number, now = Date.now()): string {
  const day = new Date(ts)
  if (day.toDateString() === new Date(now).toDateString()) return logClock(ts)
  return `${day.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${logClock(ts)}`
}

/** The same with milliseconds: 09:05:02.041. */
export const logClockMs = (ts: number): string => `${logClock(ts)}.${String(new Date(ts).getMilliseconds()).padStart(3, '0')}`
