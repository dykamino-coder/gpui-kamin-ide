import type { SwitchMarkerEntry } from '../conversation/switch-record'
import { present } from '../utils/file-state'
import { replaceFile } from '../utils/replace-file'
import { checkedCursor } from './antigravity-cursor-validation'
// Buffer one projection pass. Flush the rows before saving the cursor.
import fs from 'node:fs'
import { appendRecord } from '../conversation/journal-record'

export const restoring = new Set<string>()

export function projectionOutput(target: number | string) {
  let chunks: string[] = []
  let bytes = 0
  function flush() {
    if (!bytes) return
    const data = chunks.join('')
    chunks = []
    bytes = 0
    if (typeof target === 'string') return fs.promises.appendFile(target, data, { mode: 0o600 })
    fs.writeFileSync(target, data)
  }
  function emit(encoded: string) {
    chunks.push(encoded)
    bytes += Buffer.byteLength(encoded)
    if (typeof target === 'number' && bytes >= 65536) flush()
  }
  return { emit, flush }
}

/** Append a Bridge-owned switch marker to a stopped Antigravity projection and
 *  advance its cursor atomically so the next start does not truncate it away. */
export function appendAntigravityTranscriptMarker(output: string, marker: SwitchMarkerEntry): () => void {
  const cursorFile = `${output}.cursor`
  if (!present(output) || !present(cursorFile)) return () => {}
  const prevCursorRaw = fs.readFileSync(cursorFile, 'utf8')
  const cursor = checkedCursor(JSON.parse(prevCursorRaw))
  if (
    restoring.has(output) ||
    present(output + '.ready') ||
    present(cursorFile + '.pending') ||
    fs.statSync(output).size !== cursor.output
  )
    throw new Error('Antigravity projection has uncommitted steps. Reopen the chat and retry.')
  const prevOutput = cursor.output
  const entry = { ...marker, parentUuid: cursor.parent }
  cursor.output += appendRecord(output, entry)
  cursor.parent = entry.uuid
  replaceFile(cursorFile, JSON.stringify(cursor))
  return () => {
    try {
      fs.truncateSync(output, prevOutput)
      replaceFile(cursorFile, prevCursorRaw)
    } catch {
      /* best effort */
    }
  }
}
