import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { mainPromptText, withoutPasteWrapper } from '@kamin/bridge-submissions'
import { withoutContextBlocks } from '../engine/context-block'
import { visitLinesBackwards } from './log-read'
import type { Uploads } from './submission-attachments'

const digest = (s: string) => createHash('sha256').update(s).digest('hex')
function prompt(entry: JsonlEntry) {
  const raw = mainPromptText(entry)
  return raw && withoutPasteWrapper(withoutContextBlocks(raw))
}

// A delivery can be a small slice after compaction. A second copy outside
// the slice still invalidates a text-only receipt. Read the whole log once.
function uniquePrompts(log: string) {
  const rows = new Map<string, string | undefined>()
  visitLinesBackwards(
    log,
    (line) => {
      if (!line.trim()) return false
      const entry = JSON.parse(line) as JsonlEntry
      const text = prompt(entry)
      if (text) {
        const key = digest(text)
        rows.set(key, rows.has(key) ? undefined : entry.uuid)
      }
      return false
    },
    true,
  )
  return rows
}

/** Read-only evidence for pre-manifest rows. Never promote it to a receipt. */
export function legacyUploads(log: string) {
  let unique: ReturnType<typeof uniquePrompts> | null | undefined
  return (entry: JsonlEntry, dir: string): Uploads | undefined => {
    if (!log || !entry.uuid || unique === null) return
    const text = prompt(entry)
    if (!text || !/[\\/]/.test(text)) return
    const key = digest(text)
    const receipt = path.join(dir, key + '.json')
    try {
      if (!fs.statSync(receipt, { throwIfNoEntry: false })?.isFile()) return
      unique ??= uniquePrompts(log)
      if (unique.get(key) !== entry.uuid) return
      const files: unknown = JSON.parse(fs.readFileSync(receipt, 'utf8'))
      const lines = new Set(text.split(/\r?\n/))
      if (
        !Array.isArray(files) ||
        !files.length ||
        files.length > 64 ||
        files.some((file) => typeof file !== 'string' || !lines.has(file) || !path.win32.isAbsolute(file))
      )
        return
      return files.map((file) => ({
        path: file,
        name: path.win32.basename(file),
        ext: path.win32.extname(file).slice(1),
      }))
    } catch {
      unique = null
      return
    }
  }
}
