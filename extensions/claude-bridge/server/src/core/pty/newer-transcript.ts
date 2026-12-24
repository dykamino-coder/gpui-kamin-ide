// Discovery finds a newer transcript in the session's folder; this decides what
// it is before the session moves to it. A successor journal keeps the chat; a
// chat started by `/clear` is another one, and the chat left stays its own.
import path from 'node:path'
import { transcriptIdOf } from '../conversation/native-paths'
import { registeredTimers } from '../utils/registered-timers'
import { bornBefore } from './jsonl-line'
import { continuesTranscript } from './transcript-ancestry'

const { setTimeout } = registeredTimers('core.pty.newer-transcript')

/** The CLI creates the file and writes its first rows at once; a file still
 *  without a row after this long is taken as a chat of its own. */
const FIRST_ROW_MS = 1_000
const LOOK_MS = 50

export class NewerTranscript {
  /** Transcripts the session explicitly left by a resume; discovery skips them. */
  readonly left = new Set<string>()
  /** The chat the session's own CLI said it runs (its SessionStart hook). */
  private reported: string | null = null
  /** When the CLI last reported an inline resume (null: never). */
  resumedAt: number | null = null
  private judging = false

  /** A file created before the CLI reported a resume (the `/clear` just before
   *  it, often still undiscovered) is the chat the CLI has left: it must not
   *  take the view from the resumed one. */
  private leftByResume(candidate: string): boolean {
    if (this.resumedAt === null || !bornBefore(candidate, this.resumedAt)) return false
    this.left.add(candidate)
    return true
  }

  report(chat: string): void {
    this.reported = chat
    for (const file of this.left) if (transcriptIdOf(path.basename(file)) === chat) this.left.delete(file)
  }

  /** Two chats in one folder can be open at once, each with its own CLI: a
   *  chat this session's CLI did not report belongs to the other one. */
  private foreign(candidate: string): boolean {
    if (this.reported === null || transcriptIdOf(path.basename(candidate)) === this.reported) return false
    this.left.add(candidate)
    return true
  }

  /** Calls `follow` once with the relation of `next` to `previous`. Discovery
   *  repeats itself while the question is open: those calls do nothing. */
  async judge(previous: string, next: string, follow: (relation: 'continued' | 'separate') => void): Promise<void> {
    if (this.judging || this.leftByResume(next)) return
    this.judging = true
    let continues: boolean | null = null
    try {
      for (const until = Date.now() + FIRST_ROW_MS; continues === null;) {
        continues = await continuesTranscript(previous, next)
        if (continues === null && Date.now() >= until) break
        if (continues === null) await new Promise((resolve) => setTimeout(resolve, LOOK_MS))
      }
    } catch {
      // One of the files is gone: nothing proves a continuation.
    } finally {
      this.judging = false
    }
    if (this.leftByResume(next)) return
    if (continues) follow('continued')
    else if (!this.foreign(next)) follow('separate')
  }
}
