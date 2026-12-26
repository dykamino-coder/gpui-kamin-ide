import type { DisplaySegment } from '../../signals/compact-segments'

// Made for the first label: the first formatter of a page loads the locale data.
let dates: Intl.DateTimeFormat | undefined
const written = (date: Date): string => (dates ??= new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })).format(date)

/** `from …`, or `until …` for a part whose start is not known. */
function when(separator: string, start: string | undefined, end: string | undefined): string {
  const date = new Date(start || end || NaN)
  return Number.isFinite(date.getTime()) ? separator + (start ? 'from ' : 'until ') + written(date) : ''
}

const startOf = (seg: DisplaySegment, before: DisplaySegment | undefined) => (seg.resident ? before?.ts : seg.fromTs)
const endOf = (seg: DisplaySegment) => seg.toTs || seg.ts

export function partLabel(segs: readonly DisplaySegment[], index: number): string {
  const seg = segs[index]!
  const title = seg.isLatest ? 'Current' : index === 0 ? 'Original' : 'Conversation ' + (index + 1)
  return title + when(' · ', startOf(seg, segs[index - 1]), endOf(seg))
}

export function groupLabel(segs: readonly DisplaySegment[], first: number, size: number): string {
  const parts = segs.slice(first, first + size)
  const messages = parts.reduce((sum, seg) => sum + (seg.count ?? NaN), 0)
  const counted = Number.isNaN(messages) ? '' : ` · ${messages.toLocaleString()} ${messages === 1 ? 'message' : 'messages'}`
  return `Conversations ${first + 1}–${first + parts.length}${counted}${when('\n', startOf(parts[0]!, segs[first - 1]), endOf(parts.at(-1)!))}`
}
