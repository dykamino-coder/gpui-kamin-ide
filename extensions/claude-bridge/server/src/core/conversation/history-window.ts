// The end of a conversation that fits into the joining engine's window. Rows
// come in one at a time and those that cannot fit any more are let go at once:
// a long chat costs the memory of the window, not of the chat.
//
// The kept rows are complete records. A call and its result, including any
// intervening records, form one indivisible interval. No source model call and
// no rewrite of the archived conversation is involved.

import type { HandoffSource } from '../engine/handoff-source'
import { engineDescriptor } from '../engine/engines'
import type { DeliveryBudget } from './continuation'
import { compactionSummary, formatCompaction, HiddenCompactions } from './compaction-notice'
import { isTurnEntry } from './turn-entries'
import { formatSwitchCompact, isSwitchEntry, updateTrackedAgent, type AgentIdentity } from './switch-record'
import type { LogItem } from './log-read'

/** Largest share of the window a summary of the left out part may take. */
const SUMMARY_SHARE = 0.25

export interface BoundedHistory {
  items: LogItem[]
  /** What the target is told about the rows left out. */
  earlier?: string
}

export class HistoryWindow {
  private items: LogItem[] = []
  private costs: number[] = []
  private cost = 0
  /** Rows let go so far: the place of `items[0]` in the whole history. */
  private base = 0
  private turns = 0
  private readonly calls = new Map<string, number>()
  private intervals: Array<[number, number]> = []
  private omitted = 0
  private first: string | undefined
  private last: string | undefined
  private readonly omittedSwitches: string[] = []
  private tracked: AgentIdentity | null = null
  /** The last compaction among the rows left out: it stands for them. */
  private compaction = ''
  private readonly hidden = new HiddenCompactions()
  private readonly capacity: number

  constructor(
    private readonly source: HandoffSource,
    private readonly budget: DeliveryBudget | undefined,
  ) {
    this.capacity = budget?.capacity ?? Infinity
  }

  push(item: LogItem): void {
    const at = this.base + this.items.length
    this.items.push(item)
    if (this.capacity === Infinity || !this.budget) return
    const { entry } = item
    const turn = isTurnEntry(entry)
    const cost = turn ? this.budget.estimate(entry.message?.content) : 0
    this.costs.push(cost)
    this.cost += cost
    if (turn) {
      if (!entry.isCompactSummary) this.turns++
      if (Array.isArray(entry.message?.content)) this.link(entry.message.content, at)
    }
    if (this.cost > this.capacity * 2) this.letGo()
  }

  private link(content: readonly { type: string }[], at: number): void {
    for (const block of content as readonly { type: string; id?: string; tool_use_id?: string }[]) {
      if (block.type === 'tool_use' && block.id) this.calls.set(block.id, at)
      if (block.type !== 'tool_result') continue
      const start = this.calls.get(block.tool_use_id ?? '')
      if (start !== undefined) this.intervals.push([start, at])
    }
  }

  /** The history cannot begin with a row whose successors alone are too much. */
  private letGo(): void {
    let gone = 0
    while (this.cost - this.costs[gone]! > this.capacity) this.omit(gone++)
    this.items.splice(0, gone)
    this.costs.splice(0, gone)
    this.base += gone
    this.intervals = this.intervals.filter(([, to]) => to > this.base)
  }

  private omit(index: number): void {
    this.cost -= this.costs[index]!
    const { entry } = this.items[index]!
    if (isSwitchEntry(entry)) {
      this.omittedSwitches.push(formatSwitchCompact(entry, this.tracked))
    } else if (compactionSummary(entry)) {
      const text = formatCompaction(entry, this.tracked)
      this.compaction = this.budget!.estimate(text) <= this.capacity * SUMMARY_SHARE ? text : ''
    } else if (isTurnEntry(entry)) {
      this.omitted++
      if (entry.timestamp) {
        this.first ??= entry.timestamp
        this.last = entry.timestamp
      }
    }
    this.hidden.read(entry, this.tracked)
    this.tracked = updateTrackedAgent(this.tracked, entry)
  }

  /** `compactions`: what is known of them; '' when a later summary is among the rows that are loaded. */
  private boundary(compactions: string): string {
    const { source } = this
    const tool = engineDescriptor(source.target ?? source.engine).mcpTool.name
    const switchesNote = this.omittedSwitches.length ? ` Earlier switches: ${this.omittedSwitches.join('; ')}.` : ''
    return (
      `[Bridge history boundary: ${this.turns - this.omitted} messages loaded verbatim; ${this.omitted} earlier messages ` +
      `(${this.first ?? 'date unavailable'} — ${this.last ?? 'date unavailable'}) are not loaded. They remain in conversation ${source.conversationId}. ` +
      `Read them with ${tool('project_session_read')} (session_id: "${source.conversationId}", from_index: 0); ` +
      `use ${tool('project_session_outline')} to locate other ranges.${switchesNote} This is a history boundary, not a user request.]` +
      (compactions ? `\n\n${compactions}` : '')
    )
  }

  /** The rows that fit; call it once, after the last row. */
  finish(): BoundedHistory {
    const { items, base } = this
    if (!this.budget || this.cost <= this.capacity) return { items }
    const edges = new Int32Array(items.length + 2)
    for (const [from, to] of this.intervals) {
      const start = Math.max(from - base, 0)
      edges[start + 1] = edges[start + 1]! + 1
      edges[to - base + 1] = edges[to - base + 1]! - 1
    }
    let crossing = 0
    const lastKept = items.reduce((last, { entry }, at) => (compactionSummary(entry) ? at : last), -1)
    for (let cut = 1; cut <= items.length; cut++) {
      this.omit(cut - 1)
      crossing += edges[cut]!
      if (crossing) continue
      const compaction =
        lastKept >= cut ? '' : [this.compaction, this.hidden.note(this.source)].filter(Boolean).join('\n\n')
      if (this.cost + this.budget.estimate(compaction) > this.capacity && cut < items.length) continue
      const earlier = this.boundary(compaction)
      if (this.cost + this.budget.estimate(earlier) <= this.capacity || cut === items.length)
        return { items: items.slice(cut), earlier }
    }
    return { items: [] }
  }
}
