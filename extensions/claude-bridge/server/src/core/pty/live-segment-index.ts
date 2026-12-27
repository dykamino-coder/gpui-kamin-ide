import type { JsonlEntry, JsonlStatus } from '@kamin/bridge-contracts/jsonl-types'
import { registeredTimers } from '../utils/registered-timers'
import type { ChildAgentIndex } from './child-agent-index'
import { parseJsonlLine } from './jsonl-line'
import { readJsonlLines } from './jsonl-lines'
import { CHECKPOINT_BYTES, type PagedIndexCache } from './paged-index-cache'
import { SegmentIndexBuilder, type SegmentIndex } from './segment-index-builder'
import type { WatchedTranscript } from './watched-transcript'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.live-segment-index')
/** Longest delay of a live segment-count update (see announceSoon). */
const INDEX_ANNOUNCE_MS = 500

interface IndexHost {
  status: (status: JsonlStatus) => void
  /** Live dashboard counters: `reset` once at the start of every full replay,
   *  `entry` for every parsed entry (replay + tail). */
  reset?: () => void
  entry?: (entry: JsonlEntry, end: number, file: string | null, start: number, toolCalls: number) => void
  /** The counter pass reached the end of its input, independently of delivery. */
  ready: (file: string) => void
  openCache: () => PagedIndexCache | undefined
}

/** What the server keeps of a transcript while it reads it forward: the segment
 *  index (compaction boundaries, counts, child agents) and the dashboard
 *  counters. Every record goes in once, whichever pass read it. */
export class LiveSegmentIndex {
  /** The index a client was told of last. */
  published: SegmentIndex | undefined
  private builder: SegmentIndexBuilder | undefined
  private offset = 0
  private countedTo = 0
  private caching?: PagedIndexCache
  // rebuild runs one full re-parse at a time; a boundary met during it owes one more.
  private rebuilding = false
  private rebuildAgain = false
  private announcing: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly at: WatchedTranscript,
    private readonly children: ChildAgentIndex,
    private readonly host: IndexHost,
  ) {}

  /** A paged pass has read the file, or a part of it. */
  get started(): boolean {
    return !!this.builder
  }

  /** The pass has read up to here. */
  get end(): number {
    return this.offset
  }

  newBuilder(): SegmentIndexBuilder {
    return new SegmentIndexBuilder(this.children)
  }

  noteTitle(source: string, start: number, end: number): void {
    this.caching?.noteTitle(source, start, end)
  }

  ready(file: string): void {
    this.host.ready(file)
  }

  /** Folds one record into the live dashboard counters exactly once. The
   *  counters follow the file by byte position, whichever pass read the record
   *  (full replay, index pass, tail) and whether or not a client took it: a
   *  reattach re-reading the tail no longer counts it twice. */
  count(entry: JsonlEntry, start: number, end: number, toolCalls: number): void {
    if (start < this.countedTo) return
    this.countedTo = end
    this.host.entry?.(entry, end, this.at.filePath, start, toolCalls)
  }

  /** Both replay modes hand the same cursor and accumulator to the live tail. */
  install(builder: SegmentIndexBuilder, end: number): SegmentIndex {
    // This publication supersedes any pending tail announcement. Otherwise
    // its timer can consume the fresh builder's lists during a replay.
    this.stop()
    this.builder = builder
    this.offset = end
    this.published = builder.build()
    return this.published
  }

  /** Counters restart from zero; the next pass folds the file from byte 0. */
  resetCounters(): void {
    this.countedTo = 0
    this.host.reset?.()
  }

  reset(): void {
    this.stop()
    this.published = undefined
    this.builder = undefined
    this.offset = 0
  }

  stop(): void {
    if (this.announcing) clearTimeout(this.announcing)
    this.announcing = null
  }

  /** One coalesced pass for segment counts and child metadata. A concurrent
   *  boundary schedules another pass instead of publishing out of order. */
  async rebuild(): Promise<void> {
    if (!this.at.filePath || this.at.stopped) return
    if (this.rebuilding) {
      this.rebuildAgain = true
      return
    }
    this.rebuilding = true
    try {
      do {
        this.rebuildAgain = false
        const { filePath, signal } = this.at
        if (!filePath || this.at.stopped) return
        const live = this.at.current()
        const cache =
          !this.builder && !this.countedTo && this.at.paged && (this.at.fileStamp?.size ?? 0) >= CHECKPOINT_BYTES
            ? this.host.openCache()
            : undefined
        const saved = cache && (await cache.load(filePath, this.children, live, signal))
        if (!live()) return
        if (saved) this.countedTo = saved.end
        this.caching = cache
        const builder = saved?.builder ?? this.builder?.clone() ?? this.newBuilder()
        const start = saved?.end ?? (this.builder ? this.offset : 0)
        let end = start
        try {
          for await (const line of readJsonlLines(filePath, { signal, start, onChunk: cache?.onChunk, idle: true })) {
            if (!live()) return
            if (!line.terminated) break
            const parsed = parseJsonlLine(line.text)
            if (parsed) {
              builder.add(parsed, line.start, line.end, cache && (() => cache.noteAgent(line.start, line.end)))
              // The counters fill here too, so they do not wait for a client.
              this.count(parsed, line.start, line.end, builder.toolCalls)
            }
            end = line.end
          }
        } catch {
          return
        }
        if (!live()) return
        this.host.ready(filePath)
        this.caching = undefined
        void cache?.save(filePath, builder, end, live).catch(() => {
          /* A cache miss only costs a scan. */
        })
        this.host.status({ status: 'watching', filePath, segmentIndex: this.install(builder, end) })
      } while (this.rebuildAgain && !this.at.stopped)
    } finally {
      this.caching = undefined
      this.rebuilding = false
      if (this.rebuildAgain && !this.at.stopped) void this.rebuild()
    }
  }

  /** Fold freshly tailed records into the segment index when it already covers
   *  everything before them; otherwise let the forward rebuild catch up. */
  async extend(entries: JsonlEntry[], spans: Array<[number, number]>, from: number, to: number): Promise<void> {
    if (!this.builder || this.rebuilding || this.offset < from) {
      await this.rebuild()
      return
    }
    const before = this.offset
    for (const [i, parsed] of entries.entries()) {
      const [start, end] = spans[i]!
      if (start < this.offset) continue // already folded by an earlier pass
      this.builder.add(parsed, start, end)
      this.count(parsed, start, end, this.builder.toolCalls)
    }
    this.offset = Math.max(this.offset, to)
    if (this.offset === before || !this.at.filePath) return
    this.published = this.builder.build(false)
    this.announceSoon()
  }

  /** Live growth only moves the newest segment's count: announce it at most
   *  every INDEX_ANNOUNCE_MS instead of one status frame per tailed record. A
   *  new boundary still goes out at once (rebuild). */
  announceSoon(): void {
    // A read that finishes after stop() must not arm a timer nobody clears.
    if (this.at.stopped || this.announcing) return
    this.announcing = setTimeout(() => {
      this.announcing = null
      const { filePath, stopped } = this.at
      if (stopped || !filePath || !this.builder) return
      this.host.status({ status: 'watching', filePath, segmentIndex: this.builder.build() })
    }, INDEX_ANNOUNCE_MS)
  }
}
