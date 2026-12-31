import fsp from 'node:fs/promises'
import { fingerprintTranscript } from './jsonl-fingerprint'
import { replayWhole } from './jsonl-full-replay'
import type { HistoryRequest } from '../types/history'
import type { LiveTail } from './jsonl-live-tail'
import { openPage, type ReplayParts } from './jsonl-page-opening'
import type { LiveSegmentIndex } from './live-segment-index'
import type { SegmentIndex } from './segment-index-builder'
import type { SubagentTails } from './subagent-tails'
import type { TranscriptOutput } from './transcript-output'
import type { WatchedTranscript } from './watched-transcript'

/** Shows the transcript to the client again: a new file, a client that came
 *  back, a file that was rewritten under the watcher. */
export class TranscriptReplay {
  private readonly parts: ReplayParts

  constructor(
    private readonly at: WatchedTranscript,
    private readonly output: TranscriptOutput,
    private readonly index: LiveSegmentIndex,
    private readonly tail: LiveTail,
    private readonly subagents: SubagentTails,
  ) {
    const follow = () => tail.start()
    this.parts = { at, output, index, follow, rewritten: (file) => this.rewritten(file) }
  }

  show(): void {
    void showTranscript(this.parts)
  }

  /** Re-emit the whole current file (all segments) to the client. Used when a
   *  client reattaches to a live session — its chat state starts empty and
   *  needs the same replay a fresh resume would get. Tailing continues; the
   *  generation bump cancels any still-running previous replay. */
  all(history?: HistoryRequest): void {
    if (history) this.at.history = history
    if (this.at.stopped) return
    if (!this.at.filePath) {
      // An empty chat still owes a completion signal to the client watchdog.
      // Discovery keeps polling for the first message. Until its first search
      // ended nobody knows whether there is a history: discovery answers then.
      if (this.at.searched) this.output.status({ status: 'searching', replayComplete: true })
      return
    }
    // Stop the live tail BEFORE re-reading from byte 0 (as a file switch does):
    // otherwise the running poller/watcher and this full replay both parse any
    // line the CLI appends during the reattach window, double-folding it into
    // the live stat counters. The replay re-arms the tail from the fresh offset
    // once it's known.
    this.tail.pause()
    // Recreate only the selected reader for paged clients; old clients still
    // receive the legacy discovery replay. Never open unselected transcripts.
    this.subagents.release()
    void this.subagents.scan()
    this.show()
  }

  /** The followed file has other content now. */
  rewritten(filePath: string | null): void {
    if (!filePath || this.at.stopped || this.at.filePath !== filePath) return
    // Reuse the existing cache/mirror reset event, without changing the
    // conversation identity: a same-path repair still belongs to this chat.
    if (this.at.paged) this.at.replaceOnPage = true
    else this.output.status({ status: 'watching', filePath, compacted: true, replayComplete: false })
    this.tail.close()
    this.at.lastOffset = 0
    this.index.reset()
    this.all()
  }
}

/** Shows the client the transcript as it is now, by its history mode, and lets
 *  the live tail go on from there. The replay before this one is over. */
async function showTranscript(parts: ReplayParts): Promise<void> {
  const { at, output, index, follow } = parts
  const { filePath } = at
  if (at.stopped || !filePath) return
  const read = at.beginRead()
  const { live } = read
  let segmentIndex: SegmentIndex | undefined

  // Full replay restarts the live dashboard counters from zero — the reads
  // below re-accumulate the whole file, so a reattach won't double-count.
  if (!at.paged || !index.started) index.resetCounters()

  try {
    const stat = await fsp.stat(filePath)
    at.timing('readInitialContent.stat', `${String(Math.round(stat.size / 1024))}KB`)
    if (!live()) return
    at.fileIdentity = `${stat.dev}:${stat.ino}`
    at.fileStamp = { size: stat.size, mtime: stat.mtimeMs }
    if (stat.size === 0) return showEmpty(parts, filePath)
    if (at.paged) {
      if (!(await openPage(parts, filePath, stat, live))) return
      read.done()
      void showTranscript(parts)
      return
    }
    segmentIndex = await replayWhole(parts, filePath, stat, read)
    if (!segmentIndex) return
  } catch (err) {
    if (!live()) return
    output.status({
      status: 'error',
      error: `Failed to read initial content: ${String(err)}`,
    })
    follow()
    output.status({ status: 'watching', filePath, replayComplete: true })
    return
  } finally {
    read.done()
  }

  // Signal that all historical entries have been sent — and hand over the
  // file's fingerprint, so a client mirroring the transcript can later prove
  // its copy is a prefix of this same file.
  const fp = await fingerprintTranscript(filePath)
  if (!live()) return
  output.status({
    status: 'watching',
    filePath,
    replayComplete: true,
    ...(fp ? { fileHead: fp.head, fileSize: fp.size } : {}),
    // Live tailing runs during delivery. Replay completion must not roll
    // back counters already advanced by an append during that delivery.
    segmentIndex: { ...segmentIndex, ...index.published },
  })
}

/** An empty transcript still has to SAY it finished: `replayComplete` is
 *  the client's only signal that the chat is done loading. */
function showEmpty({ at, output, index, follow }: ReplayParts, filePath: string): void {
  if (at.paged && (at.replaceOnPage || index.end || at.history?.cursor?.pos || at.history?.pageProof?.pos)) {
    index.reset()
    index.resetCounters()
    at.replaceOnPage = false
    at.history = { mode: 'paged' }
    output.status({ status: 'watching', filePath, compacted: true })
  }
  at.lastOffset = 0
  at.pagedEnd = null
  at.lastShown = undefined
  follow()
  index.ready(filePath)
  output.status({
    status: 'watching',
    filePath,
    replayComplete: true,
    segmentIndex: index.install(index.newBuilder(), 0),
  })
}
