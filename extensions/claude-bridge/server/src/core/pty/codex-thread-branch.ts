// `/branch` in a ChatGPT chat: codex copies the thread (thread/fork) and the
// chat continues on the copy, as Claude's /branch does; the original stays a
// conversation of the chat (/resume). Bridge's own records of the thread — its
// projected transcript and its choice record — start as copies too, so the
// chat shows the same history and keeps the same mode, model and context.
import fs from 'node:fs'
import { copyBoundedSync } from '../utils/bounded-copy'
import path from 'node:path'

/** The transcript of `to`: every row of `from`'s, re-addressed to `to`. */
export function copyThreadTranscript(transcript: string, from: string, to: string): string {
  const target = path.join(path.dirname(transcript), `${to}.jsonl`)
  let text = ''
  try {
    text = fs.readFileSync(transcript, 'utf8')
  } catch {
    // No rows yet: the branch starts empty, as the thread does.
  }
  const rows = text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        const row = JSON.parse(line) as Record<string, unknown>
        return JSON.stringify(row.sessionId === from ? { ...row, sessionId: to } : row)
      } catch {
        return line
      }
    })
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, rows.length ? `${rows.join('\n')}\n` : '', { mode: 0o600 })
  return target
}

/** The choice record of `to` (mode, model, delivered context) as `from`'s. */
export function copyChoiceRecord(file: (threadId: string) => string, from: string, to: string): void {
  try {
    copyBoundedSync(file(from), file(to))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
