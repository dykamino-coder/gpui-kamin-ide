/** The local time of a log line: 09:05:02. */
export function logClock(ts: number): string {
  const d = new Date(ts)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((part) => String(part).padStart(2, '0')).join(':')
}

/** The same with milliseconds: 09:05:02.041. */
export const logClockMs = (ts: number): string => `${logClock(ts)}.${String(new Date(ts).getMilliseconds()).padStart(3, '0')}`
