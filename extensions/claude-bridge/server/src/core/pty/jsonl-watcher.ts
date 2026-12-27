// ============================================================================
// JSONL File Watcher — discovers and tails Claude Code session JSONL files
//
// Key design: each PTY session gets its own settingsDir as CWD.
// Claude CLI computes a project slug from CWD and stores JSONL files in
// ~/.claude/projects/<slug>/<sessionId>.jsonl
//
// This watcher only looks in the correct slug directory for the session,
// NOT in the entire ~/.claude/projects/ tree (which would pick up unrelated
// conversations like the user's own Claude Code sessions).
//
// The parts share one WatchedTranscript. TranscriptDiscovery finds the file,
// TranscriptReplay shows it, LiveTail follows it, TranscriptSuccession tells
// when the chat goes on in another file (a compaction, /clear, a resume).
// LiveSegmentIndex and SubagentTails read along.
// ============================================================================
import path from 'node:path'
import type { JsonlEntry, JsonlStatus } from '@kamin/bridge-contracts/jsonl-types'
import { slugDirOf } from '../conversation/native-paths'
import { noteAppended } from '../engine/transcript-digest'
import type { HistoryRequest } from '../types/history'
import { ChildAgentIndex } from './child-agent-index'
import { LiveTail } from './jsonl-live-tail'
import { streamFrom } from './jsonl-page-opening'
import { LiveSegmentIndex } from './live-segment-index'
import type { PagedIndexCache } from './paged-index-cache'
import { SubagentTails } from './subagent-tails'
import { PROJECTS_DIR, TranscriptDiscovery } from './transcript-discovery'
import { TranscriptOutput, type SendEntries, type SubagentSender } from './transcript-output'
import { detachedReader, segmentRange, type TranscriptReader } from './transcript-reader'
import { TranscriptReplay } from './transcript-replay'
import { TranscriptSuccession, type TranscriptSwitchReason } from './transcript-succession'
import type { HistoryEnd } from './transcript-touch'
import { WatchedTranscript } from './watched-transcript'

export type { TranscriptSwitchReason } from './transcript-succession'

export class JsonlWatcher {
  /** A multi-engine chat tails its unified log; each engine writes sub-agents under its own native
   *  session: the running one's (the reader), every segment's (the child index). */
  subagentsDirOf?: () => string | null
  childDirsOf?: () => readonly string[]
  processStartedAt?: () => number | undefined
  /** Every record on its way to the client (live tail, the first read of a new
   *  file, history pages), before it waits for a writable socket: server-side
   *  consumers (read receipts) do not stall while no client is attached. A
   *  retried or split delivery repeats records here. */
  onEntries?: (entries: readonly JsonlEntry[]) => void
  /** Whether the consumer of `onEntries` waits for rows behind a batch no client takes. */
  rowsWanted?: () => boolean
  onRead?: () => void
  /** The counter pass reached the end of its input, independently of delivery. */
  onStatsReady?: (file: string) => void
  openIndexCache?: () => PagedIndexCache

  private readonly at: WatchedTranscript
  private readonly output: TranscriptOutput
  private readonly index: LiveSegmentIndex
  private readonly subagents: SubagentTails
  private readonly tail: LiveTail
  private readonly replay: TranscriptReplay
  private readonly succession: TranscriptSuccession
  private readonly discovery: TranscriptDiscovery

  /**
   * @param sessionCreatedAt — timestamp when PTY session was created
   * @param sendEntries — callback to send parsed JSONL entries to client
   * @param sendStatus — callback to send watcher status to client
   * @param onUserEntry — callback for user-type entries (input counting)
   * @param settingsDir — the PTY session's settingsDir (used as CWD, determines slug)
   * @param onConversationId — callback when conversationId is discovered from JSONL filename
   * @param sendSubagentEntries — callback to send subagent JSONL entries to client
   */
  constructor(
    sessionCreatedAt: number,
    sendEntries: SendEntries,
    private readonly sendStatus: (status: JsonlStatus) => void,
    onUserEntry?: (entry: JsonlEntry) => void,
    settingsDir?: string,
    private readonly onConversationId?: (conversationId: string, reason?: TranscriptSwitchReason) => void,
    sendSubagentEntries?: SubagentSender,
    onReplayReset?: () => void,
    onStatsEntry?: (entry: JsonlEntry, end: number, file: string | null, start: number, toolCalls: number) => void,
    writable?: () => boolean,
    history?: HistoryRequest & { continued?: true },
    captureSubagentSender?: () => SubagentSender,
  ) {
    // Without a settingsDir all projects are scanned (legacy behavior).
    const at = (this.at = new WatchedTranscript(settingsDir ? slugDirOf(settingsDir, PROJECTS_DIR) : null, history))
    const children = new ChildAgentIndex(() => this.processStartedAt?.())
    this.output = new TranscriptOutput(at, {
      ...{ send: sendEntries, status: sendStatus, writable },
      passing: (entries) => this.onEntries?.(entries),
      rowsWanted: () => !!this.rowsWanted?.(),
    })
    this.index = new LiveSegmentIndex(at, children, {
      ...{ status: sendStatus, reset: onReplayReset, entry: onStatsEntry },
      ready: (file) => this.onStatsReady?.(file),
      openCache: () => this.openIndexCache?.(),
    })
    this.subagents = new SubagentTails(at, {
      ...{ send: sendSubagentEntries, capture: captureSubagentSender },
      dir: () => this.subagentsDirOf?.(),
      dirs: () => this.childDirsOf?.(),
      scanned: async (dirs, live) => {
        if (await children.scan(dirs, live)) this.index.announceSoon()
      },
    })
    this.tail = new LiveTail(at, this.output, this.index, {
      userEntry: onUserEntry,
      read: () => this.onRead?.(),
      rewritten: (file) => this.replay.rewritten(file),
    })
    this.replay = new TranscriptReplay(at, this.output, this.index, this.tail, this.subagents)
    this.succession = new TranscriptSuccession(at, {
      sessionCreatedAt,
      processStartedAt: () => this.processStartedAt?.(),
      switchTo: (file, reason) => this.switchToFile(file, reason),
    })
    this.discovery = new TranscriptDiscovery(at, {
      sessionCreatedAt,
      fixed: () => this.succession.fixed,
      found: (file) => this.open(file),
      empty: () => sendStatus({ status: 'searching', replayComplete: true }),
    })
  }

  /** A server-owned transcript has a known path even before its first write. */
  start(fixedTranscript?: string, resumed?: string): void {
    if (this.at.stopped || this.at.started) return
    this.succession.fixed = fixedTranscript
    this.at.start()
    // Continuing an opening's preview: the client shows that history already.
    if (!this.at.history?.continued) this.sendStatus({ status: 'searching' })
    this.discovery.start(resumed)
  }

  stop(): void {
    this.at.stopped = true
    this.at.cancelRead() // cancel any in-flight replay, including its reads
    this.discovery.stop()
    this.tail.release()
    this.index.stop()
    this.succession.stop()
    this.subagents.stop()
  }

  private open(file: string): void {
    // A chat from before the conversation digest gets one, in the background,
    // before a switch or a chat tool needs it (engine/transcript-digest.ts).
    noteAppended(file)
    // Extract conversationId from filename (UUID without .jsonl extension)
    this.onConversationId?.(path.basename(file, '.jsonl'))
    this.sendStatus({ status: 'watching', filePath: file })
    void this.subagents.scan()
    this.replay.show()
    this.succession.watch()
  }

  /**
   * Switch to a new JSONL file (compaction detected, or an explicit resume).
   * Stops polling old file, reads new file from beginning.
   */
  private switchToFile(file: string, reason: TranscriptSwitchReason): void {
    // Revoke A's readers/searches before callbacks can announce B's identity.
    this.subagents.release()
    this.tail.release()
    this.at.filePath = file
    this.at.lastOffset = 0
    this.index.reset()
    this.succession.moved(file)
    // Extract conversationId from new filename (compaction creates a new conversation)
    this.onConversationId?.(path.basename(file, '.jsonl'), reason)
    // Notify client about the switch — compacted flag tells renderer to clear old entries
    if (this.at.paged) this.at.replaceOnPage = true
    else this.sendStatus({ status: 'watching', filePath: file, compacted: true })
    this.replay.show()
  }

  replayAll(history?: HistoryRequest): void {
    this.replay.all(history)
  }

  historyRewritten(): void {
    this.replay.rewritten(this.at.filePath)
  }

  adoptResumedTranscript(conversationId: string): boolean {
    return this.succession.adoptResumed(conversationId)
  }

  followFixedTranscript(file: string): boolean {
    return this.succession.followFixed(file)
  }

  /** The session left a chat of several engines. `projected`: Bridge names its next transcript. */
  leaveSharedLog(settingsDir: string, left: string | null, projected: boolean): void {
    this.subagentsDirOf = this.childDirsOf = undefined
    this.succession.leaveSharedLog(settingsDir, left, projected)
  }

  /** An outside signal that the transcript probably changed: a CLI hook reaches the server right
   *  around its JSONL write. `started`: its SessionStart names the chat it runs now. Settles once a new search is done. */
  poke(started?: { session_id?: string; source?: string }): Promise<void> | undefined {
    const chat = this.succession.report(started)
    if (this.at.stopped) return
    if (chat) this.succession.discovered(chat)
    else if (!this.at.filePath) return this.discovery.poke()
    else this.tail.poke()
  }

  scanSubagents(): Promise<void> {
    return this.subagents.scan()
  }

  selectSubagent(agentId: string | null): void {
    this.subagents.select(agentId)
  }

  noteTitle(source: string, start: number, end: number): void {
    this.index.noteTitle(source, start, end)
  }

  readSince(since: number): boolean {
    return this.tail.readSince(since)
  }

  historyEnd(): HistoryEnd | null {
    return this.at.historyEnd()
  }

  getFilePath(): string | null {
    return this.at.filePath
  }

  /** Tops a client up from the byte it has; see jsonl-page-opening.ts. */
  async streamFrom(offset: number, live: () => boolean): Promise<number> {
    return this.at.filePath ? streamFrom(this.output, this.at.filePath, offset, live) : offset
  }

  async segmentRange(fromTs: string, toTs: string): Promise<{ lower: number; upper: number } | null> {
    return segmentRange(this.at.filePath, this.index.published, fromTs, toTs)
  }
  leftRanges = () => this.index.published?.left

  /** Reads this transcript after the watcher is gone, without holding it. */
  detachedReader(): TranscriptReader {
    return detachedReader(this.at.filePath, this.index.published)
  }
}
