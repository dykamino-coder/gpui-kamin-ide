import type { JsonlEntry, JsonlStatus } from '@kamin/bridge-contracts/jsonl-types'
import { registeredTimers } from '../utils/registered-timers'
import { isChatStoredEntry } from '@kamin/bridge-client/transcript'
import { deliverBatch } from './jsonl-delivery'
import { TAIL_BATCH_BYTES } from './jsonl-live-tail'
import type { SendOutcome, Tagged } from './jsonl-replay'
import { RowsAhead } from './jsonl-rows-ahead'
import { lastRecord } from './transcript-touch'
import type { WatchedTranscript } from './watched-transcript'

const { setTimeout } = registeredTimers('core.pty.transcript-output')

/** `replay`: records of the history or the preview that come OUT of the file's
 *  order. With it the client does NOT move the mirror's cursor. The preview sends
 *  the end of the file first; the cursor would jump there, and what the resume had
 *  not sent yet would be dropped as a repeat for good.
 *  False: the frame was dropped (backpressure, closed socket) and the tail
 *  keeps its offset, so a slow client loses no transcript lines. */
export type SendEntries = (entries: JsonlEntry[], replay?: boolean) => boolean | SendOutcome

// `boolean | void`, NOT void: the subagent watcher must see a dropped frame to
// avoid advancing its offset past lines the client never got (the 6.3.25 rule).
// Typing this `void` silently discarded that signal all the way down.
export type SubagentSender = (
  agentName: string,
  entries: JsonlEntry[],
  agentId?: string,
) => boolean | void | SendOutcome

interface OutputHost {
  send: SendEntries
  status: (status: JsonlStatus) => void
  /** True when the client socket can take another frame (open and under the
   *  replay high-water mark). Absent = always writable (tests). */
  writable?: () => boolean
  /** Records on their way, before they wait for a writable socket. */
  passing: (entries: readonly JsonlEntry[]) => void
  /** Whether the server itself waits for rows behind a batch no client takes. */
  rowsWanted: () => boolean
}

/** The way of a transcript's records and states to its client. */
export class TranscriptOutput {
  readonly send: SendEntries
  readonly status: (status: JsonlStatus) => void
  readonly writable?: () => boolean
  private readonly ahead: RowsAhead
  private runStart: number | undefined

  constructor(
    private readonly at: WatchedTranscript,
    private readonly host: OutputHost,
  ) {
    this.send = host.send
    this.status = host.status
    this.writable = host.writable
    this.ahead = new RowsAhead(TAIL_BATCH_BYTES, host.passing, (startedAt) => at.readTo(startedAt))
  }

  /** The next record of the chat says that nothing lies between `pos` and it. A
   *  client that holds less than that knows by it which records it missed.
   *  Undefined: the records go on from the ones the client has. */
  startRun(pos: number | undefined): void {
    this.runStart = pos
  }

  async deliver(entries: JsonlEntry[], replay: boolean, live: () => boolean): Promise<boolean> {
    // Account for source records once, even if a large frame needs splitting.
    if (entries.length) this.host.passing(entries)
    this.at.lastShown = lastRecord(entries) ?? this.at.lastShown
    this.ahead.passed(this.at.generation, entries)
    const first = this.runStart === undefined ? undefined : (entries.find(isChatStoredEntry) as Tagged | undefined)
    if (first) first._since = this.runStart
    try {
      const sent = await deliverBatch(entries, {
        send: (batch) => this.send(batch, replay),
        writable: this.writable,
        live,
        waiting: () => void (this.host.rowsWanted() && this.ahead.read(this.at.filePath, live)),
        delay,
      })
      if (first && sent) this.runStart = undefined
      return sent
    } finally {
      this.ahead.close()
    }
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
