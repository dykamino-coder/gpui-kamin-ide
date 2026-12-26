import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { asTurnEntry } from '../conversation/turn-entries'
import { verifiedMessageText } from '../pty/message-file'
import { blocks, parseEntry, type Entry } from './render'

const marker = '<!-- bridge-message-file:'
const markerBytes = Buffer.from(marker)

/** The body of an uploaded message may contain a hit absent from the JSONL.
 * A split marker or JSON Unicode escape may cross a reader window. */
export function includeReceipts(possible?: (part: Buffer, split: boolean) => boolean) {
  if (!possible) return
  return (part: Buffer, split: boolean) => split || possible(part, split) || part.includes(markerBytes)
}

export function possibleReceipt(line: string) {
  return line.includes(marker)
}

/** Resolve only a verified receipt from the authorized main transcript.
 * Raw reads, subagent logs and the byte positions used by cursors stay native. */
export function projectEntry(line: string | null, roots?: readonly string[]): Entry | null {
  const row = parseEntry(line)
  const entry = row && (asTurnEntry(row as unknown as JsonlEntry) as unknown as Entry)
  if (!entry || !roots?.length || entry.type !== 'user') return entry
  const text = verifiedMessageText(entry, roots)
  if (text === undefined) return entry
  const rest = blocks(entry)?.filter((block) => block.type !== 'text')
  const content = rest?.length ? [{ type: 'text', text }, ...rest] : text
  return { ...entry, type: 'user', sentAsFile: true, message: { role: 'user', content } }
}
