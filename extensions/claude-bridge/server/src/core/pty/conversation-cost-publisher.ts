// The one source of a chat's cost figure (`session:cost`): the conversation's
// per-engine totals folded over every record of its journal, in file order,
// exactly once (the watcher's counters, live-segment-index.ts). The page
// only displays it; it no longer sums the history pages it happens to hold.
//
// A fold restarts from byte 0 on a full replay and in every new session of the
// conversation (an engine switch starts one). Its partial totals are never
// published: a figure goes out only once the fold has read the journal up to
// where it stood one check earlier. The journal only grows, so a published
// figure covers ever more of it.

import fs from 'node:fs'
import { ConversationStatisticsFold } from './conversation-statistics'
import { summaryStore, type SummaryStore } from '../stats/database/chat-summary'
import { warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'
import {
  ConversationCost,
  sameCostTotals,
  type ConversationCostTotals,
  type CostEntry,
  type EngineCost,
} from '@kamin/bridge-contracts/conversation-cost'
import type { PricingTable } from '@kamin/bridge-contracts/engine-pricing'
import type { PtySession } from '../types/pty'
import { pricingOf } from '../dashboard/controllers/engine-spend'
import { sendToClient } from './session-io'
import { agentsCostChanged, readAgentsCost, showAgentsCost, withAgents } from './agents-cost'
import { onRollupWritten } from '../stats/database/rollup-transaction'
const { clearTimeout, setTimeout } = registeredTimers('core.pty.conversation-cost-publisher')

/** How often a held fold is checked again. */
export const COST_CHECK_MS = 250

function fileSize(file: string): number | null {
  try {
    return fs.statSync(file).size
  } catch {
    return null
  }
}

export class ConversationCostPublisher {
  private generation = 0
  private indexing = false
  private fold: ConversationCost
  private statistics = new ConversationStatisticsFold()
  private file: string | null = null
  private end = 0
  /** Journal size at the previous check; -1 before the first. */
  private seen = -1
  private idleChecks = 0
  private lastEnd = -1
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The chat's own figure; its agents' part is added as it is sent. */
  private published: ConversationCostTotals | null = null
  private agents: EngineCost[] = []

  constructor(
    private readonly send: (cost: ConversationCostTotals) => void,
    private readonly sizeOf: (file: string) => number | null = fileSize,
    private readonly pricing: (engine: string) => PricingTable = pricingOf,
    private readonly store?: SummaryStore,
    private readonly changed?: () => void,
  ) {
    this.fold = new ConversationCost(pricing)
  }

  /** The fold restarts from the journal's first byte. What was published stays. */
  reset(file?: string | null): void {
    this.indexing = !!file
    if (file && file !== this.file) {
      this.file = file
      this.published = null
      this.agents = []
    }
    this.generation++
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.fold = new ConversationCost(this.pricing)
    this.statistics = new ConversationStatisticsFold()
    this.end = 0
    this.seen = -1
    this.lastEnd = -1
    this.idleChecks = 0
    if (this.indexing && this.published) this.schedule()
    if (this.indexing && !this.published && this.store) void this.restore(this.generation)
  }

  checkpoint() {
    return { cost: this.fold.checkpoint(), statistics: this.statistics.checkpoint(), end: this.end }
  }

  resume(saved: ReturnType<ConversationCostPublisher['checkpoint']>): void {
    const fold = ConversationCost.resume(this.pricing, saved.cost)
    const statistics = ConversationStatisticsFold.resume(saved.statistics)
    this.fold = fold
    this.statistics = statistics
    this.end = saved.end
  }

  /** An idle timer cannot distinguish a slow index pass from a torn tail. */
  finishReplay(file: string): void {
    if (!this.indexing || file !== this.file) return
    this.indexing = false
    if (this.timer) clearTimeout(this.timer)
    this.check()
  }

  private async restore(generation: number): Promise<void> {
    try {
      const saved = await this.store?.read()
      if (!saved || generation !== this.generation || this.published) return
      this.published = saved
      this.show()
      this.changed?.()
    } catch {
      warnLog('Chat statistics cache unavailable; using journal')
    }
  }

  /** One record folded, ending at byte `end` of `file`. */
  accept(entry: CostEntry, end: number, file: string | null, toolCalls?: number): void {
    if (file !== this.file) {
      if (this.file) {
        this.reset()
        this.published = null
        this.agents = []
      }
      this.file = file
      this.seen = -1
    }
    if (!this.indexing && !this.end && !this.published && this.store) void this.restore(this.generation)
    this.fold.accept(entry)
    this.statistics.accept(entry, toolCalls)
    this.end = end
    if (!this.indexing) this.schedule()
  }

  /** Publish the totals if the fold has caught up with the journal. */
  check(): void {
    this.timer = null
    if (this.indexing) {
      this.markUpdating()
      return
    }
    const size = this.file ? this.sizeOf(this.file) : null
    if (size === null) return
    const target = this.seen < 0 ? size : Math.min(size, this.seen)
    const idle = this.end === this.lastEnd && size === this.seen
    this.seen = size
    this.lastEnd = this.end
    this.idleChecks = idle ? this.idleChecks + 1 : 0
    // A last line still being written is never folded: a fold that read
    // nothing for two checks of an unchanged journal has read all it will.
    if (this.end < target && this.idleChecks < 2) {
      this.markUpdating()
      this.schedule()
      return
    }
    const totals = { ...this.fold.totals(), statistics: this.statistics.snapshot() }
    if (sameCostTotals(this.published, totals)) return
    this.published = totals
    this.show()
    this.changed?.()
    void this.store?.save(totals, this.end).catch(() => warnLog('Cannot cache chat statistics'))
  }

  /** A new socket gets the last figure at once. */
  resend(): void {
    this.show()
  }

  /** What the chat's agents spent, by the statistics. */
  setAgents(agents: EngineCost[]): void {
    if (JSON.stringify(agents) === JSON.stringify(this.agents)) return
    this.agents = agents
    this.show()
  }

  private show(): void {
    if (this.published) this.send(withAgents(this.published, this.agents))
  }

  dispose(): void {
    this.generation++
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private markUpdating(): void {
    const stats = this.published?.statistics
    if (!this.published || !stats || stats.updating) return
    this.published = { ...this.published, statistics: { ...stats, updating: true } }
    this.show()
  }

  private schedule(): void {
    if (this.timer) return
    this.timer = setTimeout(() => this.check(), COST_CHECK_MS)
    this.timer.unref?.()
  }
}

const publishers = new WeakMap<PtySession, ConversationCostPublisher>()
onRollupWritten(readAgentsCost)

export function conversationCostPublisher(session: PtySession): ConversationCostPublisher {
  let publisher = publishers.get(session)
  if (!publisher) {
    publisher = new ConversationCostPublisher(
      (cost) => sendToClient(session.ws, { type: 'session:cost', sessionId: session.id, cost }),
      fileSize,
      pricingOf,
      summaryStore(session, async () => (await import('../stats/database/lifecycle')).getDb()),
      () => agentsCostChanged(session),
    )
    publishers.set(session, publisher)
    const own = publisher
    showAgentsCost(session, (agents) => own.setAgents(agents))
  }
  return publisher
}

/** Re-send the conversation's cost to a reattached client. */
export function resendConversationCost(session: PtySession): void {
  publishers.get(session)?.resend()
}
