import { historyModel } from '../session/model-label.js'
import { isSyntheticUserText } from '../session/transcript-noise.js'
import { isMainChatUserEntry } from '../session/transcript-roles.js'
import type { SentRecord } from '../session/sent-record.js'

const WINDOW = 200
const fields = new Set(['type', 'uuid', 'parentUuid', 'timestamp', 'message', '_pos', '_posEnd', '_ord', '_since', 'sessionId', 'cwd', 'version'])
const messageFields = new Set(['id', 'role', 'content', 'type', 'model'])

/** A conservative cut. The earlier turns must contribute no tools, usage,
 * receipts, compact boundaries or pieces of an answer to the visible turns.
 * Unknown records take the complete path. Never decide this from an id alone. */
export function openingHistory(rows: SentRecord[]): SentRecord[] {
  if (rows.length <= WINDOW) return rows
  let parent: string | null = null
  let end = 0
  let lastPrompt = ''
  let prompts = 0
  const answers = new Set<string>()
  const ids = new Set<string>()
  for (const row of rows) {
    const message = row.message
    if (!row.uuid || ids.has(row.uuid) || row.parentUuid !== parent || row._pos !== end ||
        !Number.isSafeInteger(row._posEnd) || row._posEnd! <= end || !message ||
        Object.keys(row).some(k => !fields.has(k)) || Object.keys(message).some(k => !messageFields.has(k))) return rows
    ids.add(row.uuid)
    const content = message.content
    const block = Array.isArray(content) && content.length === 1 ? content[0] : undefined
    const text = typeof content === 'string' ? content : block?.type === 'text' ? block.text : undefined
    if (typeof text !== 'string' || !text.trim()) return rows
    if (row.type === 'assistant') {
      if (message.role !== 'assistant' || !message.id || answers.has(message.id)) return rows
      answers.add(message.id)
    } else {
      if (row.type !== 'user' || message.role !== 'user' || text.includes('<')) return rows
      // Arrow-up seeds its last 100 prompts from the opening rows. Commands,
      // service records and repeated prompts cannot prove that coverage.
      if (ids.size > rows.length - WINDOW) {
        const prompt = text.trim()
        if (!isMainChatUserEntry(row) || isSyntheticUserText(prompt) || prompt === lastPrompt ||
            /^(?:\[Request interrupted|Unknown command:|Base directory for this skill:)/.test(prompt)) return rows
        lastPrompt = prompt
        prompts++
      }
    }
    parent = row.uuid
    end = row._posEnd!
  }
  // Begin on a turn boundary. A long answer without its prompt is ambiguous.
  const at = rows.length - WINDOW
  if (prompts < 100 || rows[at]?.type !== 'user') return rows
  const tail = rows.slice(at)
  // No engine changes are permitted above. The last model can be older than
  // the window if newer replies carried no model label.
  return historyModel(tail, '') === historyModel(rows, '') ? tail : rows
}

/** A page entirely inside the host's existing cache. Never bridge a hole in
 * the file, even if both endpoints have survived eviction. */
export function heldPage(rows: SentRecord[], before: number, count: number): SentRecord[] | undefined {
  if (!Number.isSafeInteger(before) || before <= 0 || !Number.isSafeInteger(count) || count < 1) return
  const end = rows.findIndex(row => row._posEnd === before) + 1
  if (!end) return
  const start = Math.max(0, end - Math.min(count, 400))
  let cursor = before
  for (let i = end - 1; i >= start; i--) {
    const row = rows[i]!
    if (row._posEnd !== cursor || row._pos === undefined || row._pos < 0 || row._pos >= cursor) return
    if (before - row._pos > 1024 * 1024) return i + 1 === end ? undefined : rows.slice(i + 1, end)
    cursor = row._pos
  }
  return rows.slice(start, end)
}
