// The one source of a chat's cost figure (`session:cost`): the conversation's
// per-engine totals folded over every record of its journal, in file order,
// exactly once (the watcher's stats fold, jsonl-watcher.ts foldStats). The page
// only displays it; it no longer sums the history pages it happens to hold.
//
// A fold restarts from byte 0 on a full replay and in every new session of the
// conversation (an engine switch starts one). Its partial totals are never
// published: a figure goes out only once the fold has read the journal up to
// where it stood one check earlier. The journal only grows, so a published
// figure covers ever more of it.

import fs from 'node:fs'
import { registeredTimers } from '../utils/registered-timers'
import {
  ConversationCost,
  sameCostTotals,
  type ConversationCostTotals,
  type CostEntry,
} from '@kamin/bridge-contracts/conversation-cost'
import type { PricingTable } from '@kamin/bridge-contracts/engine-pricing'
import type { PtySession } from '../types/pty'
import { pricingOf } from '../dashboard/controllers/engine-spend'
import { sendToClient } from './session-io'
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
  private fold: ConversationCost
  private file: string | null = null
  private end = 0
  /** Journal size at the previous check; -1 before the first. */
  private seen = -1
  private idleChecks = 0
  private lastEnd = -1
  private timer: ReturnType<typeof setTimeout> | null = null
  private published: ConversationCostTotals | null = null

  constructor(
    private readonly send: (cost: ConversationCostTotals) => void,
    private readonly sizeOf: (file: string) => number | null = fileSize,
    private readonly pricing: (engine: string) => PricingTable = pricingOf,
  ) {
    this.fold = new ConversationCost(pricing)
  }

  /** The fold restarts from the journal's first byte. What was published stays. */
  reset(): void {
    this.fold = new ConversationCost(this.pricing)
    this.end = 0
    this.seen = -1
    this.lastEnd = -1
    this.idleChecks = 0
  }

  /** One record folded, ending at byte `end` of `file`. */
  accept(entry: CostEntry, end: number, file: string | null): void {
    if (file !== this.file) {
      this.file = file
      this.seen = -1
    }
    this.fold.accept(entry)
    this.end = end
    this.schedule()
  }

  /** Publish the totals if the fold has caught up with the journal. */
  check(): void {
    this.timer = null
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
      this.schedule()
      return
    }
    const totals = this.fold.totals()
    if (sameCostTotals(this.published, totals)) return
    this.published = totals
    this.send(totals)
  }

  /** A new socket gets the last figure at once. */
  resend(): void {
    if (this.published) this.send(this.published)
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private schedule(): void {
    if (this.timer) return
    this.timer = setTimeout(() => this.check(), COST_CHECK_MS)
    this.timer.unref?.()
  }
}

const publishers = new WeakMap<PtySession, ConversationCostPublisher>()

export function conversationCostPublisher(session: PtySession): ConversationCostPublisher {
  let publisher = publishers.get(session)
  if (!publisher) {
    publisher = new ConversationCostPublisher((cost) =>
      sendToClient(session.ws, { type: 'session:cost', sessionId: session.id, cost }),
    )
    publishers.set(session, publisher)
  }
  return publisher
}

/** Re-send the conversation's cost to a reattached client. */
export function resendConversationCost(session: PtySession): void {
  publishers.get(session)?.resend()
}
