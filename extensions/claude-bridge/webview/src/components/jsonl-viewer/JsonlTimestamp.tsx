import type { JSX } from 'preact'
import { signal } from '@preact/signals'

interface JsonlTimestampProps {
  timestamp: string
}

/** The clock every relative label reads. One shared timer, started by the
 *  first label: without it a label kept the age it had when its row was last
 *  rendered, so after a history replay a re-rendered question said "2h ago"
 *  while the untouched answer to it still said "just now". */
const TICK_MS = 30_000
let ticking: ReturnType<typeof setInterval> | undefined
export const stampClock = signal(Date.now(), {
  watched() {
    ticking = setInterval(() => { stampClock.value = Date.now() }, TICK_MS)
    ;(ticking as { unref?: () => void }).unref?.()
  },
  unwatched() {
    clearInterval(ticking)
    ticking = undefined
  },
})

// Chat text is English, so dates are too, whatever the machine's language; the
// time zone stays the machine's. Written here: the first Intl formatter of a
// page loads the locale data, which took 12 ms of the task that opens a chat.
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** Saturday, October 31, 2026 at 11:30:00 PM. */
function fullStamp(d: Date): string {
  const two = (value: number): string => String(value).padStart(2, '0')
  const time = `${d.getHours() % 12 || 12}:${two(d.getMinutes())}:${two(d.getSeconds())} ${d.getHours() < 12 ? 'AM' : 'PM'}`
  return `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} at ${time}`
}

/** Short relative label for a message time: "just now", "2m ago", "3h ago",
 *  "5d ago", then a short absolute date once an entry is older than a week
 *  (relative distances stop being useful past that point). */
export function formatRelativeStamp(ts: string, now = Date.now()): { short: string; full: string } {
  const d = new Date(ts)
  const t = d.getTime()
  if (Number.isNaN(t)) return { short: '', full: '' }
  // Future or clock-skew: treat as "just now" rather than a negative age.
  const secs = Math.max(0, Math.floor((now - t) / 1000))
  let short: string
  if (secs < 60) short = 'just now'
  else if (secs < 3600) short = `${Math.floor(secs / 60)}m ago`
  else if (secs < 86400) short = `${Math.floor(secs / 3600)}h ago`
  else if (secs < 604800) short = `${Math.floor(secs / 86400)}d ago`
  else short = `${MONTHS[d.getMonth()]!.slice(0, 3)} ${d.getDate()}, ${d.getFullYear()}`
  return { short, full: fullStamp(d) }
}

export function JsonlTimestamp({ timestamp }: JsonlTimestampProps): JSX.Element {
  // Reading the clock subscribes only this label: a tick re-renders the
  // labels, not their rows. Date.now() keeps a fresh render exact between ticks.
  void stampClock.value
  const { short, full } = formatRelativeStamp(timestamp, Date.now())
  return (
    <span style="color:var(--text-muted);font-size:var(--fs-xs)" data-tooltip={full} title={full}>
      {short}
    </span>
  )
}
