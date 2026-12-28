import type { BranchRow } from './active-branch.js'
import { rewoundFrom } from './rewind-row.js'
import { ConversationMessageCounter } from './conversation-messages.js'
import { isMainChatUserEntry, isSubagentRecord, userText } from './transcript-roles.js'

/** The parent key of a chat's first message. */
const START = ''

/** One conversation between two compactions. */
export interface BranchSegment {
  /** Where its boundary row is; 0 for the first one. */
  at: number
  ts?: string
  uuid?: string | undefined
  /** Its messages, without those a rewind left. */
  count: number
}
/** A place /rewind can return to, named by the row a message was sent after. */
interface Point {
  /** Where that message starts, and the segment's count before it. */
  at: number
  count: number
  /** What went on from there: a second copy of its row is not a rewind. */
  message?: string | undefined
}

/** The segments a chat stands on and the parts of its file a /rewind left,
 *  read row by row.
 *
 * `/rewind` writes nothing itself. What follows it goes to the end of the file
 * and names an older row, one that another message was already sent after: the
 * next message as its parent, a compaction as the end of what it summarised.
 * Where Bridge's module runs, a notice follows at once (rewind-row.ts).
 * The file only grows, so all that was written from that other message up to the
 * new row was left, compactions included.
 *
 * Only the places a rewind can return to are kept, so a long chat costs one
 * entry per message of the person, not one per row. Positions are the caller's:
 * bytes of the file or indexes of a list. */
export class BranchSegments {
  segments: BranchSegment[] = [{ at: 0, count: 0 }]
  /** The parts that were left, `[from, to)`, in file order. */
  left: [number, number][] = []
  private points = new Map<string, Point>()
  /** A command run right after the rewind writes a caveat before the message. */
  private caveats = new Map<string, { point: Point; from: number }>()
  /** Messages the last compaction carried over. `copied`: the last of them that `/branch` wrote behind the summary. */
  private kept: { summary: string | undefined; uuids: string[]; copied?: string | undefined } | undefined
  private messages = new ConversationMessageCounter()

  add(row: BranchRow, at: number, end = at + 1): void {
    if (row.type === 'system' && row.subtype === 'compact_boundary') return this.compact(row, at, end)
    if (row.__streaming === undefined && row.uuid && !isSubagentRecord(row)) this.follow(row, row.uuid, at, end)
    this.segments.at(-1)!.count += this.messages.add(row)
    this.copied(row, end)
  }

  checkpoint() {
    return {
      segments: this.segments,
      left: this.left,
      points: [...this.points],
      caveats: [...this.caveats],
      kept: this.kept && { ...this.kept },
      messages: this.messages.checkpoint(),
    }
  }

  static resume(saved: ReturnType<BranchSegments['checkpoint']>): BranchSegments {
    const branch = new BranchSegments()
    branch.segments = saved.segments.map((segment) => ({ ...segment }))
    branch.left = [...saved.left]
    branch.points = new Map(saved.points.map(([uuid, point]) => [uuid, { ...point }]))
    branch.caveats = new Map(saved.caveats)
    branch.kept = saved.kept && { ...saved.kept }
    branch.messages = ConversationMessageCounter.resume(saved.messages)
    return branch
  }

  private follow(row: BranchRow, uuid: string, at: number, end: number): void {
    const from = rewoundFrom(row)
    if (from !== undefined) {
      // The CLI's own link is wrong after a rewind to the start (withRewinds).
      const point = [...this.points.values()].find(({ message }) => message === from) ??
        this.returned(row.parentUuid ?? START, at)?.point
      return point && this.rewind(point, at, uuid)
    }
    const parent = row.parentUuid === null ? START : row.parentUuid
    if (parent !== undefined) {
      const back = this.returned(parent, at)
      if (isMainChatUserEntry(row)) {
        if (!back) this.points.set(parent, { at, count: this.segments.at(-1)!.count, message: uuid })
        else if (back.point.message !== uuid) this.rewind(back.point, back.from, uuid)
      } else if (back && (this.caveats.has(parent) || isCommandCaveat(row))) this.caveats.set(uuid, back)
    }
    if (uuid === this.kept?.summary) this.carryOver(end)
  }

  /** Set when what is written `at` goes on from a place the chat went back to. */
  private returned(parent: string, at: number): { point: Point; from: number } | undefined {
    const point = this.points.get(parent)
    return this.caveats.get(parent) ?? (point && { point, from: at })
  }

  private rewind(to: Point, end: number, message: string | undefined): void {
    to.message = message
    while (this.segments.length > 1 && this.segments.at(-1)!.at >= to.at) this.segments.pop()
    this.segments.at(-1)!.count = to.count
    this.messages = new ConversationMessageCounter()
    while (this.left.length && this.left.at(-1)![0] >= to.at) this.left.pop()
    if (end > to.at) this.left.push([to.at, end])
    for (const [uuid, point] of this.points) if (point.at > to.at) this.points.delete(uuid)
    this.caveats.clear()
    this.kept = undefined
  }

  private compact(row: BranchRow, at: number, end: number): void {
    if (!row.timestamp) return
    const { preservedMessages: kept, preservedSegment } = row.compactMetadata ?? {}
    const tail = row.logicalParentUuid
    // Messages kept after the summary reach further than `tail`. When those
    // before it were kept, no field names the end of what was summarised.
    const last = preservedSegment?.anchorUuid === row.uuid ? undefined : preservedSegment?.tailUuid ?? tail
    const back = last ? this.returned(last, at) : undefined
    const copy = this.segments.some((segment, k) => k > 0 && segment.uuid === row.uuid)
    if (back && !copy) this.rewind(back.point, back.from, row.uuid)
    else if (tail && !this.points.has(tail)) this.points.set(tail, { at, count: this.segments.at(-1)!.count })
    this.segments.push({ at, ts: row.timestamp, uuid: row.uuid, count: 0 })
    this.messages = new ConversationMessageCounter()
    const uuids = (typeof kept === 'object' && kept.uuids) || (preservedSegment?.tailUuid ? [preservedSegment.tailUuid] : [])
    this.kept = { summary: preservedSegment?.anchorUuid, uuids }
    this.carryOver(end)
  }

  /** `/branch` writes a chat the way the CLI holds it: the messages a compaction
   *  kept stand behind its summary. What follows them is not a rewind. */
  private copied(row: BranchRow, end: number): void {
    const kept = this.kept
    if (!kept?.summary || !row.uuid || row.parentUuid !== (kept.copied ?? kept.summary) || !kept.uuids.includes(row.uuid)) return
    kept.copied = row.uuid
    this.carryOver(end)
  }

  /** The CLI places the messages a compaction kept behind its summary: a rewind
   *  to one of them returns to there, not to before the compaction. */
  private carryOver(at: number): void {
    for (const uuid of this.kept!.uuids) this.points.set(uuid, { at, count: this.segments.at(-1)!.count })
  }
}

function isCommandCaveat(row: BranchRow): boolean {
  return row.type === 'user' && !!row.isMeta && userText(row.message?.content).startsWith('<local-command-caveat>')
}
