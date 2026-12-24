// What a conversation cost so far, per engine, folded one journal record at a
// time in file order. The server folds every record of the conversation once
// (pty/session-jsonl-stats.ts) and publishes the totals (`session:cost`); the
// chat page only displays them. The page holds only the pages of history it has
// loaded, so a sum over those changed with every replay, page and engine switch.
//
// Claude lines (no engine field) are priced by Anthropic's base rates, one
// model turn once (several lines share a message.id). Every other engine's
// usage line is priced by the table the engine registry names for it, until
// that engine reports its own cost for the requests: the report replaces the
// table's estimate for exactly the requests it covers. A record that names no
// model (a compaction's usage) is priced as its engine's latest answer, or as
// the first one to come, and the share says so (`modelEstimated`).

import { anthropicRate, costForUsage, type UsageBlock } from './anthropic-pricing.js'
import { isEngineUsageLine, isServiceUsage, lineEngine } from './engine-accounting.js'
import { EngineCostProjection, type CostLine } from './engine-cost-projection.js'
import type { PricingTable } from './engine-pricing.js'
import { add, priceTokens, subtract, type TableShare, type Tokens } from './table-share.js'

/** One engine's share of the conversation's cost. */
export interface EngineCost {
  engine: string
  /** The cost the engine reported itself when it did, else the API-equivalent
   *  USD of its priced models. */
  usd: number
  /** Tokens of models its table has no price for (0 when the engine reported
   *  its cost: it priced them itself). */
  unpricedTokens: number
  /** Whether `usd` is the engine's own figure, and whether it called it an estimate. */
  reported?: boolean
  estimated?: boolean
  /** Uncovered requests priced by the registry, alongside an engine report. */
  tablePriced?: boolean
  /** Part of `usd` is priced by the nearest answer's model: its records named none. */
  modelEstimated?: boolean
}

/** Whole-journal totals. Missing token usage is distinct from a measured zero. */
export interface ConversationStatistics {
  userMessages: number
  assistantMessages: number
  toolCalls: number
  compactions: number
  tokens: number | null
  engines: string[]
  updating?: boolean
}

/** A conversation's cost: Claude's API cost and the other engines' shares. */
export interface ConversationCostTotals {
  cost: number
  engineCosts: EngineCost[]
  /** `modelEstimated` of Claude's share. */
  modelEstimated?: boolean
  /** The part of these totals the chat's agents spent, per engine. */
  agents?: EngineCost[]
  statistics?: ConversationStatistics
}

/** A journal record as the cost reads it. */
export interface CostEntry extends CostLine {
  model?: unknown
  message?: { id?: string; model?: unknown; usage?: UsageBlock }
}

/** Usage no answer has named a model for yet; counted as unpriced tokens. */
interface Unnamed {
  engine: string
  group: string
  tokens: Tokens
}
/** What `modelEstimated` means, for the tooltips. */
export const NEAREST_MODEL = 'partly an estimate: usage without a model is priced as the nearest response'

export class ConversationCost {
  private projection = new EngineCostProjection()
  private claude = 0
  private readonly messageCosts = new Map<string, number>()
  /** Uncovered table-priced usage per engine, in order of first use. */
  private readonly table = new Map<string, TableShare>()
  /** Each still uncovered request group's table share, to withdraw on its report. */
  private readonly groups = new Map<string, TableShare & { engine: string }>()
  private readonly covered = new Set<string>()
  private readonly reported = new Map<string, { usd: number; estimated: boolean }>()
  /** Each engine's latest named answer model. */
  private readonly models = new Map<string, string>()
  private unnamed: Unnamed[] = []
  private claudeEstimated = false

  constructor(private readonly pricingOf: (engine: string) => PricingTable) {}

  /** The displayed totals alone lose the per-response maxima and unsettled
   * engine reports. Serialize before processing another record. */
  checkpoint() {
    return {
      projection: this.projection.checkpoint(), claude: this.claude, messages: [...this.messageCosts],
      table: [...this.table], groups: [...this.groups], covered: [...this.covered], reported: [...this.reported],
      models: [...this.models], unnamed: this.unnamed, claudeEstimated: this.claudeEstimated,
    }
  }

  static resume(pricing: (engine: string) => PricingTable, saved: ReturnType<ConversationCost['checkpoint']>) {
    const fold = new ConversationCost(pricing)
    fold.projection = EngineCostProjection.resume(saved.projection)
    fold.claude = saved.claude
    for (const [key, cost] of saved.messages) fold.messageCosts.set(key, cost)
    for (const [key, share] of saved.table) fold.table.set(key, share)
    for (const [key, share] of saved.groups) fold.groups.set(key, share)
    for (const key of saved.covered) fold.covered.add(key)
    for (const [key, report] of saved.reported) fold.reported.set(key, report)
    for (const [engine, model] of saved.models ?? []) fold.models.set(engine, model)
    fold.unnamed = saved.unnamed ?? []
    fold.claudeEstimated = saved.claudeEstimated ?? false
    return fold
  }

  accept(entry: CostEntry): void {
    const observation = this.projection.accept(entry)
    if (observation) {
      this.cover(observation.group)
      const previous = this.reported.get(observation.engine)
      this.reported.set(observation.engine, {
        usd: (previous?.usd ?? 0) + observation.usd,
        estimated: Boolean(previous?.estimated || observation.estimated),
      })
      return
    }
    const engineLine = isEngineUsageLine(entry)
    if (!engineLine && entry.type !== 'assistant') return
    // The same request read twice (a rescan, a duplicated line) costs once.
    if (engineLine && entry.uuid && !this.projection.usage) return
    const model = entry.model ?? entry.message?.model
    if (model === '<synthetic>') return
    const usage = entry.usage ?? entry.message?.usage
    if (!usage) return
    const engine = engineLine ? lineEngine(entry) : 'claude'
    const named = typeof model === 'string' && model ? model : null
    if (named && !isServiceUsage(entry)) {
      if (!this.models.has(engine)) this.nameEarlier(engine, named)
      this.models.set(engine, named)
    }
    const modelId = named ?? this.models.get(engine) ?? null
    if (!engineLine) {
      if (!named && modelId) this.claudeEstimated = true
      const cost = costForUsage(usage, anthropicRate(modelId))
      const messageId = entry.message?.id
      if (!messageId) {
        this.claude += cost
        return
      }
      const previous = this.messageCosts.get(messageId) ?? 0
      this.claude += Math.max(previous, cost) - previous
      this.messageCosts.set(messageId, Math.max(previous, cost))
      return
    }
    const tokens: Tokens = {
      input: usage.input_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
      cacheWrite: usage.cache_creation_input_tokens ?? 0,
      output: usage.output_tokens ?? 0,
    }
    const share = this.price(engine, modelId, tokens, !named)
    const total = this.share(this.table, engine)
    if (!this.table.has(engine)) this.table.set(engine, total)
    const group = this.projection.usage?.group ?? ''
    if (group && this.covered.has(group)) return
    if (!modelId) this.unnamed.push({ engine, group, tokens })
    add(total, share)
    if (!group) return
    const pending = this.groups.get(group) ?? { engine, usd: 0, unpricedTokens: 0, priced: 0 }
    add(pending, share)
    this.groups.set(group, pending)
  }

  totals(): ConversationCostTotals {
    const engineCosts: EngineCost[] = []
    const of = (engine: string): EngineCost => {
      let acc = engineCosts.find((c) => c.engine === engine)
      if (!acc) engineCosts.push((acc = { engine, usd: 0, unpricedTokens: 0 }))
      return acc
    }
    for (const [engine, share] of this.table) {
      const acc = of(engine)
      acc.usd += Math.max(0, share.usd)
      acc.unpricedTokens += Math.max(0, share.unpricedTokens)
      if (share.priced > 0) acc.tablePriced = true
      if ((share.nearest ?? 0) > 0) acc.modelEstimated = true
    }
    for (const [engine, own] of this.reported) {
      const acc = of(engine)
      acc.usd += own.usd
      acc.reported = true
      acc.estimated = own.estimated
    }
    return { cost: this.claude, engineCosts, ...(this.claudeEstimated ? { modelEstimated: true } : {}) }
  }

  private price(engine: string, model: string | null, tokens: Tokens, nearest: boolean): TableShare {
    return priceTokens(this.pricingOf(engine), model, tokens, nearest)
  }

  /** The engine's first named answer prices the usage read before it. */
  private nameEarlier(engine: string, model: string): void {
    const waiting = this.unnamed.filter((u) => u.engine === engine)
    if (!waiting.length) return
    this.unnamed = this.unnamed.filter((u) => u.engine !== engine)
    for (const { group, tokens } of waiting) {
      if (group && this.covered.has(group)) continue
      const targets = [this.table.get(engine), group ? this.groups.get(group) : undefined]
      for (const target of targets) {
        if (!target) continue
        subtract(target, this.price(engine, null, tokens, false))
        add(target, this.price(engine, model, tokens, true))
      }
    }
  }

  /** A report covers its requests: their table estimate leaves the total. */
  private cover(group: string): void {
    if (!group) return
    this.covered.add(group)
    const pending = this.groups.get(group)
    if (!pending) return
    this.groups.delete(group)
    const total = this.table.get(pending.engine)
    if (!total) return
    subtract(total, pending)
  }

  private share(map: Map<string, TableShare>, engine: string): TableShare {
    return map.get(engine) ?? { usd: 0, unpricedTokens: 0, priced: 0 }
  }
}

/** Whether two totals show the same amounts (no republish for the same figure). */
export function sameCostTotals(a: ConversationCostTotals | null | undefined, b: ConversationCostTotals): boolean {
  return !!a && JSON.stringify(a) === JSON.stringify(b)
}
