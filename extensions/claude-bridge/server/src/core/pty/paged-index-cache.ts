import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, stat, type FileHandle } from 'node:fs/promises'
import { promisify } from 'node:util'
import { deflate, inflate } from 'node:zlib'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import type { PagedIndexStore } from '../stats/database/paged-index-store'
import type { ChildAgentIndex } from './child-agent-index'
import type { ConversationCostPublisher } from './conversation-cost-publisher'
import { checkpointJsonlStats, prepareJsonlStats } from './session-jsonl-stats'
import { SegmentIndexBuilder } from './segment-index-builder'
import { parseJsonlLine } from './jsonl-line'
import { readRange } from './jsonl-lines'

const compress = promisify(deflate)
const unpack = promisify(inflate)
const MAX_JSON = 12 * 1024 * 1024
const MAX_BLOB = 3 * 1024 * 1024
const MAX_REFS = 2048
/** Every change of up to 500 tasks, a call and its answer each. */
const MAX_TASK_REFS = 8192
export const CHECKPOINT_BYTES = 8 * 1024 * 1024
type Span = [number, number]
type Stamp = { size: number; key: string }
type Snapshot = {
  version: string
  stamp: Stamp
  digest: string
  titles: Partial<Record<'custom' | 'ai' | 'prompt' | 'refused', Span>>
  agents: Span[]
  tasks: ReturnType<SegmentIndexBuilder['taskCheckpoint']>
  segments: ReturnType<SegmentIndexBuilder['checkpoint']>
  counters: ReturnType<typeof checkpointJsonlStats>
  publisher: ReturnType<ConversationCostPublisher['checkpoint']>
}

async function stamp(file: string): Promise<Stamp> {
  const s = await stat(file, { bigint: true })
  return { size: Number(s.size), key: [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':') }
}

/** One initial paged pass. Store counters, identities and byte ranges only.
 * The original rows used for titles and agent lifecycle remain in the journal.
 * Nothing here participates in interactive page delivery or the live tail. */
export class PagedIndexCache {
  private titles: Snapshot['titles'] = {}
  private agents: Span[] = []
  private before?: Stamp
  private digest = createHash('sha256')
  private base = 0
  private active = false

  constructor(
    private readonly session: PtySession,
    private readonly publisher: ConversationCostPublisher,
    private readonly store: PagedIndexStore,
    private readonly version: string,
    /** `refused`: the record's name is not the chat's (title-author.ts). */
    private readonly title: (entry: JsonlEntry, refused?: boolean) => void,
  ) {}

  noteTitle(source: string, start: number, end: number): void {
    if (source === 'prompt') this.titles.prompt ??= [start, end]
    if (source === 'ai' || source === 'custom' || source === 'refused') this.titles[source] = [start, end]
  }

  noteAgent(start: number, end: number): void {
    if (this.agents.length <= MAX_REFS) this.agents.push([start, end])
  }

  onChunk = (bytes: Buffer) => {
    if (this.active) this.digest.update(bytes)
  }

  async load(file: string, children: ChildAgentIndex, live: () => boolean, signal?: AbortSignal) {
    try {
      const before = (this.before = await stamp(file))
      if (!live() || before.size < CHECKPOINT_BYTES || !this.store.valid()) return
      this.active = true
      const data = await this.store.read()
      if (!data?.length || data.length > MAX_BLOB || !live()) return
      const raw = await unpack(data, { maxOutputLength: MAX_JSON })
      if (!live()) return
      const saved: Snapshot = JSON.parse(raw.toString())
      const end = saved.stamp.size
      if (
        saved.version !== this.version ||
        !Number.isSafeInteger(end) ||
        end < CHECKPOINT_BYTES ||
        end > before.size ||
        saved.agents.length > MAX_REFS ||
        saved.tasks.spans.length > MAX_TASK_REFS ||
        saved.publisher.end > end
      )
        return

      // If a writer touched the file, prove the entire prefix is unchanged.
      // A matching first and last record would miss edits in the middle.
      if (saved.stamp.key !== before.key) {
        const hash = createHash('sha256')
        for await (const bytes of createReadStream(file, { end: end - 1, highWaterMark: 1024 * 1024, signal })) {
          if (!live()) return
          hash.update(bytes)
        }
        if (hash.copy().digest('hex') !== saved.digest) return
        this.digest = hash
      }
      const builder = SegmentIndexBuilder.resume(saved.segments, children)
      const applyStats = prepareJsonlStats(this.session, saved.counters)
      const read = async (fd: FileHandle, [start, stop]: Span) => {
        if (
          !live() ||
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(stop) ||
          start < 0 ||
          stop > end ||
          stop <= start ||
          stop - start > MAX_JSON
        )
          throw Error('Invalid index reference')
        const bytes = await readRange(fd, start, stop)
        const entry = parseJsonlLine(bytes.toString())
        if (!entry || bytes.length !== stop - start) throw Error('Missing index reference')
        return entry
      }
      const titleSpan = saved.titles.custom ?? saved.titles.ai ?? saved.titles.prompt
      let title: JsonlEntry | undefined
      let refused: JsonlEntry | undefined
      if (titleSpan || saved.titles.refused || saved.agents.length || saved.tasks.spans.length) {
        // Keep one descriptor for sparse reads. Bound both the batch size and
        // total bytes, and feed lifecycle events in their original order.
        const fd = await open(file, 'r')
        try {
          const replay = async (spans: Span[], add: (entry: JsonlEntry, span: Span) => void) => {
            for (let i = 0; i < spans.length;) {
              const first = i
              let bytes = 0
              while (i < spans.length && i - first < 8) {
                const [start, end] = spans[i]!
                if (i !== first && bytes + end - start > 512 * 1024) break
                bytes += end - start
                i++
              }
              const batch = spans.slice(first, i)
              const entries = await Promise.all(batch.map((span) => read(fd, span)))
              for (const [at, entry] of entries.entries()) add(entry, batch[at]!)
            }
          }
          await replay(saved.agents, (entry) => builder.replayAgent(entry))
          const calls = new Set(saved.tasks.calls)
          await replay(saved.tasks.spans, (entry, span) => builder.replayTask(entry, span, calls))
          if (titleSpan) title = await read(fd, titleSpan)
          if (saved.titles.refused) refused = await read(fd, saved.titles.refused)
        } finally {
          await fd.close()
        }
      }
      builder.tasksReplayed(saved.tasks.end)
      if ((await stamp(file)).key !== before.key || !live() || !this.store.valid()) {
        this.active = false
        return
      }
      this.publisher.resume(saved.publisher)
      applyStats()
      this.agents = saved.agents
      this.titles = saved.titles
      this.base = end
      // The counters above are committed. A notification failure cannot rewind them.
      try {
        if (refused) this.title(refused, true)
        if (title) this.title(title)
      } catch {
        // A disconnected client will read its title at the next attach.
      }
      return { builder, end }
    } catch {
      // Rebuild a damaged checkpoint from the journal and replace it on success.
      // A rejected suffix proof must not contribute bytes to the new digest.
      this.digest = createHash('sha256')
      this.active = !!this.before && live() && this.store.valid()
      return
    }
  }

  async save(file: string, builder: SegmentIndexBuilder, end: number, live: () => boolean): Promise<void> {
    if (
      !this.active ||
      end !== this.before?.size ||
      end - this.base < CHECKPOINT_BYTES ||
      this.agents.length > MAX_REFS ||
      !this.store.valid()
    )
      return
    const tasks = builder.taskCheckpoint()
    if (tasks.spans.length > MAX_TASK_REFS) return
    const snapshot: Snapshot = {
      version: this.version,
      stamp: this.before,
      digest: this.digest.digest('hex'),
      titles: this.titles,
      agents: this.agents,
      tasks,
      segments: builder.checkpoint(),
      counters: checkpointJsonlStats(this.session),
      publisher: this.publisher.checkpoint(),
    }
    const raw = JSON.stringify(snapshot)
    if (Buffer.byteLength(raw) > MAX_JSON) return
    const bytes = await compress(raw, { level: 1 })
    if (bytes.length <= MAX_BLOB && live() && (await stamp(file)).key === this.before.key && live())
      await this.store.write(bytes)
  }
}
