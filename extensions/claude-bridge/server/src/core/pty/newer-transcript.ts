// Discovery finds a newer transcript in the session's folder; this decides what
// it is before the session moves to it. A successor journal keeps the chat; a
// chat started by `/clear` or `/branch` is another one, and the chat left stays
// its own.
import fs from 'node:fs'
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
  /** The reported chat, when a `/clear` or fork started it. */
  private separate: string | null = null
  /** The chat a `/clear` or fork started, reported before its file was there. */
  private awaited: string | null = null
  /** When the CLI last reported an inline resume (null: never). */
  resumedAt: number | null = null
  private judging = false

  /** `cliStartedAt`: when the session's current CLI process started (ms). */
  constructor(private readonly cliStartedAt: () => number | undefined = () => undefined) {}

  /** A file created before the CLI reported a resume (the `/clear` just before
   *  it, often still undiscovered) is the chat the CLI has left: it must not
   *  take the view from the resumed one. */
  private leftByResume(candidate: string): boolean {
    if (this.resumedAt === null || !bornBefore(candidate, this.resumedAt)) return false
    this.left.add(candidate)
    return true
  }

  /** The CLI's SessionStart hook named its chat. Returns that chat's transcript
   *  when it lies beside `current`: discovery may have met the file before this
   *  report, taken it for another session's chat, and never looks at it again
   *  until its next row. An inline resume moves the session itself. */
  report(started: { session_id?: string; source?: string } | undefined, current: string | null): string | null {
    const chat = started?.session_id
    if (typeof chat !== 'string' || !chat) return null
    this.reported = chat
    this.separate = started?.source === 'clear' || started?.source === 'fork' ? chat : null
    this.awaited = null
    for (const file of this.left) if (transcriptIdOf(path.basename(file)) === chat) this.left.delete(file)
    if (!current || started?.source === 'resume') return null
    return this.namedFile(path.dirname(current), chat, current)
  }

  /** At the time of the report a shared chat watched a different directory. */
  enter(dir: string): string | null {
    return this.separate && this.namedFile(dir, this.separate)
  }

  private namedFile(dir: string, id: string, current?: string): string | null {
    const name = id + '.jsonl'
    if (!transcriptIdOf(name) || path.basename(name) !== name) return null
    const file = path.join(dir, name)
    if (file === current) return null
    if (fs.existsSync(file)) return file
    this.awaited = this.separate && file
    return null
  }

  /** Discovery takes the file written last, and the CLI may still write to the
   *  chat it leaves: the file its report named is taken however old it is. */
  readonly awaits = (candidate: string): boolean => {
    if (this.awaited !== candidate) return false
    this.awaited = null
    return true
  }

  /** Two chats in one folder can be open at once, each with its own CLI: a
   *  chat this session's CLI did not report belongs to the other one, also when
   *  it repeats this chat's history (a branch made elsewhere, or the chat this
   *  one was branched from). `report` takes the CLI's own new chat back, whose
   *  file comes up to half a second before its report. Before the first report the file's age tells: a CLI cannot have started a chat
   *  whose file is older than itself. A chat opened from the history used to
   *  show the one an earlier `/clear` had left beside it, until the report. */
  private foreign(candidate: string): boolean {
    const started = this.cliStartedAt()
    if (this.reported === null && (started === undefined || !bornBefore(candidate, started))) return false
    if (transcriptIdOf(path.basename(candidate)) === this.reported) return false
    this.left.add(candidate)
    return true
  }

  /** Calls `follow` once with the relation of `next` to `previous`. Discovery
   *  repeats itself while the question is open: those calls do nothing. */
  async judge(previous: string, next: string, follow: (relation: 'continued' | 'separate') => void): Promise<void> {
    // The CLI said so itself: nothing to read, and no other question holds it up.
    if (this.separate !== null && this.separate === transcriptIdOf(path.basename(next))) return follow('separate')
    if (this.judging || this.leftByResume(next)) return
    // Before reading: a chat beside this one repeats its history when one is a
    // branch of the other, which reads as a continuation in either direction.
    if (this.foreign(next)) return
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
    // Asked again: the CLI may have reported its chat while the rows were read.
    if (this.leftByResume(next) || this.foreign(next)) return
    follow(continues ? 'continued' : 'separate')
  }
}
