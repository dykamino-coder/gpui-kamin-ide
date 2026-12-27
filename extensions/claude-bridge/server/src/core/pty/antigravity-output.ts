import type { SwitchMarkerEntry } from '../conversation/switch-record'
import { present } from '../utils/file-state'
import { replaceFile } from '../utils/replace-file'
import { checkedCursor } from './antigravity-cursor-validation'
// Buffer one projection pass. Flush the rows before saving the cursor.
import fs from 'node:fs'

export function projectionOutput(fd: number) {
  let chunks: string[] = []
  let bytes = 0
  function flush() {
    if (!bytes) return
    fs.writeFileSync(fd, chunks.join(''))
    chunks = []
    bytes = 0
  }
  function emit(encoded: string) {
    chunks.push(encoded)
    bytes += Buffer.byteLength(encoded)
    if (bytes >= 65536) flush()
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
  if (present(cursorFile + '.pending') || fs.statSync(output).size !== cursor.output)
    throw new Error('Antigravity projection has uncommitted steps. Reopen the chat and retry.')
  const prevOutput = cursor.output
  const entry = { ...marker, parentUuid: cursor.parent }
  const encoded = `${JSON.stringify(entry)}\n`
  fs.appendFileSync(output, encoded, { mode: 0o600 })
  cursor.output += Buffer.byteLength(encoded)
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
