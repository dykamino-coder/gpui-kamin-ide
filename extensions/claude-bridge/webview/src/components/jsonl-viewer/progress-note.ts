// With summarized thinking, Claude's journal keeps two things in blocks of one
// type: what the model reasoned, and a note for the person about what it does
// next. The console folds the first into "Thought for 8s" and prints the second.
// No field tells them apart. A note comes whole, in a few milliseconds, after the
// reasoning where there is any; reasoning is written for half a second and more.
// In two journals (6,900 such blocks) every note but two came within 150 ms and
// no reasoning did, and those two came after the reasoning.
import type { JsonlEntryData } from '../../types/jsonl'

const NOTE_ARRIVES_WITHIN_MS = 200

/** For the rows of one message, in order: whether a row is such a note. */
export function progressNotes(): (row: JsonlEntryData) => boolean {
  let reasoned = false
  return row => {
    const content = row.message?.content
    if (row.thinkingDisplay !== 'summarized' || !Array.isArray(content) || !content.some(b => b.type === 'thinking')) return false
    const note = reasoned || (row.thinkingDurationMs ?? Infinity) < NOTE_ARRIVES_WITHIN_MS
    reasoned = true
    return note
  }
}
