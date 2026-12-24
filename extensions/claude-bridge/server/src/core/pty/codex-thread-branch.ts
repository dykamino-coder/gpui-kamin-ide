// `/branch` in a ChatGPT chat: codex copies the thread (thread/fork) and the
// chat continues on the copy, as Claude's /branch does; the original stays a
// conversation of the chat (/resume). Bridge's own records of the thread — its
// projected transcript and its choice record — start as copies too, so the
// chat shows the same history and keeps the same mode, model and context.
import fs from 'node:fs'
import path from 'node:path'
import { mapJournal } from './journal-rewrite'

/** The transcript of `to`: every row of `from`'s, re-addressed to `to`. No rows
 *  yet: the branch starts empty, as the thread does. */
export async function copyThreadTranscript(transcript: string, from: string, to: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(transcript), { recursive: true })
  await mapJournal<{ sessionId: string }>(transcript, path.join(path.dirname(transcript), `${to}.jsonl`), (row) =>
    row.sessionId === from ? { ...row, sessionId: to } : row,
  )
}
/** The choice record of `to` (mode, model, delivered context) as `from`'s. */
export function copyChoiceRecord(file: (threadId: string) => string, from: string, to: string): void {
  try {
    fs.copyFileSync(file(from), file(to))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}
