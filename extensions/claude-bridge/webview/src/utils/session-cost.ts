// Cost + context estimation using Anthropic's published base API rates.
// Keep this estimate aligned with server dashboard pricing when models change.
// Every other engine's usage lines are priced by the table the server's engine
// registry names for it (agent:preferences `engines[].pricing`), with the list
// prices shared with the dashboard (server shared/engine-pricing.ts). An engine
// that reports its own cost (`system/engine_cost` lines) is shown at that figure.
//
// Per-million-token rates in USD.
import { engineContextFactOf, engineCostOf, isEngineUsageLine, isServiceUsage, lineEngine } from '../../../server/src/shared/engine-accounting'
import { EngineCostProjection } from '../../../server/src/shared/engine-cost-projection'
import { legacyServiceUsage, type LegacyUsageState } from '../../../server/src/shared/legacy-usage'
import { apiEquivalentCost, pricingNote, type PricingTable } from '../../../server/src/shared/engine-pricing'
import { isLongOpenAiRequest } from '../../../server/src/shared/openai-pricing'
import { KNOWN_ENGINES, LEGACY_ENGINE, type AgentEngineInfo } from '@kamin/bridge-contracts/types'
import { engines } from '../signals/agent'
import { contextOccupancy } from '../../../server/src/shared/context-occupancy'

export interface CostTier {
  input: number
  output: number
  cacheWrite: number
  cacheRead: number
  /** Long-prompt rate: applies to the WHOLE request once its prompt (input +
   *  cache read + cache write) exceeds `tokens` (Haiku 5.5: 100K). */
  above?: { tokens: number; tier: CostTier }
  /** Fast-mode multiplier for every component when the API reports
   *  `usage.speed === 'fast'` (CLI 2.1.322 bills Fable 5.2 and Opus 5.5 fast
   *  turns at exactly 2× the standard rates). */
  fast?: number
}

const TIER_3_15: CostTier = { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 }
const TIER_2_10: CostTier = { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 }
const TIER_15_75: CostTier = { input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 }
const TIER_5_25: CostTier = { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 }
const TIER_4_20: CostTier = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2, fast: 2 }
const TIER_FABLE_5_1: CostTier = { input: 10, output: 50, cacheWrite: 12.5, cacheRead: 0.25 }
const TIER_FABLE_5_2: CostTier = { input: 8, output: 40, cacheWrite: 10, cacheRead: 0.2, fast: 2 }
const TIER_HAIKU: CostTier = { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
// Haiku 5.5 (platform.claude.com pricing): $0.10/$0.50 up to a 100K-token
// prompt, $0.50/$2.50 above; cache reads $0.01/$0.05. Cache writes follow the
// usual 1.25× input rate.
const TIER_HAIKU_5_5: CostTier = {
  input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01,
  above: { tokens: 100_000, tier: { input: 0.5, output: 2.5, cacheWrite: 0.625, cacheRead: 0.05 } },
}

/** Infer pricing tier from a model identifier. Falls back to Sonnet rate
 *  when nothing matches — keeps the per-session cost estimate within an
 *  order of magnitude for unknown models rather than silently showing $0. */
export function tierForModel(modelId: string | undefined | null): CostTier {
  const m = (modelId || '').toLowerCase()
  if (m.includes('haiku-5')) return TIER_HAIKU_5_5
  if (m.includes('haiku')) return TIER_HAIKU
  if (m.includes('fable-5-2')) return TIER_FABLE_5_2
  if (m.includes('fable-5-1')) return TIER_FABLE_5_1
  if (m.includes('opus-5-5')) return TIER_4_20
  // Opus 5 and legacy 4.5+ use the previous rate.
  if (m.includes('opus-5')) return TIER_5_25
  if (m.includes('opus-4-1') || m.includes('opus-4-0') || m.includes('opus-4')) {
    // Ветка 4.x ЖИВА только для стоимости СТАРЫХ логов (4.8 и ранее из
    // пикера выпилены): Opus 4.5+ — дешёвый tier, 4.0/4.1 — дорогой.
    if (m.includes('opus-4-5') || m.includes('opus-4-6') || m.includes('opus-4-7') || m.includes('opus-4-8')) return TIER_5_25
    return TIER_15_75
  }
  if (m.includes('sonnet-5-5')) return { ...TIER_2_10, cacheRead: 0.1 }
  if (m.includes('sonnet-5')) return TIER_2_10
  return TIER_3_15
}

/** Fallback context window size in tokens, used only while the CLI has not
 *  reported its own `context_window.context_window_size` (see
 *  computeContextStats). Every model the current CLI offers — Opus/Sonnet/
 *  Haiku 5.5, Fable 5.x — has a 1M window, and so do the aliases the CLI keeps
 *  in a session (`opus`, `fable`, `sonnet`, `haiku`, `default`, …: 2.1.321
 *  migrates saved Fable picks to the bare `fable` alias). Only ids that NAME a
 *  pre-5 family are 200K: those windows really were 200K unless the session
 *  ran the `[1m]` variant. Keying 1M on a whitelist of 5.x spellings instead
 *  made every alias or unfamiliar id read "100%" at 200K tokens. */
export function contextLimitForModel(modelId: string | undefined | null): number {
  const m = (modelId || '').toLowerCase()
  // `claude-opus-4-8[1m]` и подобные легаси-id расширенного окна.
  if (m.includes('1m')) return 1_000_000
  // claude-3-5-sonnet-…, claude-opus-4-8, claude-sonnet-4-6, claude-haiku-4-5,
  // Bedrock/Vertex/gateway spellings of the same families.
  if (/claude-(?:instant|[23])\b|(?:opus|sonnet|haiku)-[34]\b/.test(m)) return 200_000
  return 1_000_000
}

export interface UsageBlock {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number }
  /** `'fast'` on fast-mode turns; absent or `null` at standard speed. */
  speed?: string | null
}

export function costForUsage(usage: UsageBlock, base: CostTier): number {
  const inTok = usage.input_tokens ?? 0
  const outTok = usage.output_tokens ?? 0
  const cacheRead = usage.cache_read_input_tokens ?? 0
  const cacheWrite = usage.cache_creation_input_tokens ?? 0
  const tier = base.above && inTok + cacheRead + cacheWrite > base.above.tokens ? base.above.tier : base
  const hourWrite = Math.max(0, Math.min(cacheWrite, usage.cache_creation?.ephemeral_1h_input_tokens ?? 0))
  const speed = usage.speed === 'fast' ? (base.fast ?? 1) : 1
  return speed * (
    (inTok * tier.input +
      outTok * tier.output +
      cacheWrite * tier.cacheWrite + hourWrite * (2 * tier.input - tier.cacheWrite) +
      cacheRead * tier.cacheRead) / 1_000_000
  )
}

/** Effective input token count for context-usage display: regular input +
 *  cache read + cache creation. Matches how the API counts window pressure
 *  (cached tokens still occupy the context, they're just cheap). */
export function effectiveInputTokens(usage: UsageBlock): number {
  return (usage.input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0)
}

export function formatCost(usd: number): string {
  if (usd < 0.01) return `$${usd.toFixed(4)}`
  if (usd < 1) return `$${usd.toFixed(3)}`
  return `$${usd.toFixed(2)}`
}

/** A minimal assistant JSONL row shape for stats. */
interface StatEntry {
  type?: string
  subtype?: string
  compactMetadata?: { postTokens?: number }
  model?: unknown
  usage?: UsageBlock
  message?: { id?: string; model?: unknown; usage?: UsageBlock }
  /** Субагентский ход: у него своё окно контекста, к главному бару не относится. */
  isSidechain?: boolean
  subagentId?: string
  /** `codex` on ChatGPT lines; absent on Claude CLI lines. */
  engine?: string
  uuid?: string
  parentUuid?: string | null
  /** Model window codex reported with a usage line. */
  contextWindow?: number
  /** An engine's own cost increase (`system/engine_cost`). */
  costUsd?: number
  estimated?: boolean
  costMode?: string
  sessionId?: string
  conversationId?: string
  timestamp?: string
  usageKind?: string
}

/** One engine's share of a segment's cost. */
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
}

/** The price table the server's registry names for `engine`; an engine the
 *  client does not know has no price (its tokens stay tokens). */
export function enginePricing(engine: string, list: readonly AgentEngineInfo[] = engines.value): PricingTable {
  const known = KNOWN_ENGINES.find(info => info.id === engine)
  return list.find(info => info.id === engine)?.pricing ?? known?.pricing ?? 'unpriced'
}

export interface ContextStats {
  /** Context-window occupancy as a rounded percentage of the model limit. */
  pct: number | null
  /** Effective input tokens driving the bar (window occupancy). */
  used: number | null
  /** Full model window, never the auto-compact threshold. */
  limit: number
  /** `cli` — live snapshot; `engine` — response; `model` — estimated from id. */
  limitSource: 'cli' | 'engine' | 'model'
  autoCompactPercent: number | null
  /** Cumulative session cost (deduped by message.id). */
  cost: number
  /** Other engines' responses (usage lines), one entry per engine in order of
   *  first use: the API-equivalent list price of priced models under the
   *  engine's registry table, and the tokens of models without a price. */
  engineCosts: EngineCost[]
  /** Model id used to estimate the limit (empty when none is known). */
  model: string
  /** Compact metadata is provisional until a real post-boundary usage arrives. */
  freshness: 'usage' | 'compact' | 'pending' | 'switch'
}

/** Cost + context-pressure for ONE compact segment's entries (already sliced).
 *
 *  `isLiveSegment` decides WHICH turn drives the bar — this is the whole fix for
 *  the "context doesn't reset after /compact and then freezes" report:
 *   • live "Current" segment → the LATEST real turn (the current window occupancy,
 *     matching the CLI's `/context`). A `/compact` collapses the window, so every
 *     post-compact turn is smaller than the pre-compact peak; a peak-based bar
 *     would stick at that peak forever.
 *   • archived segment → the PEAK turn ("how full did it get before it was
 *     compacted"), which is the meaningful number for a finished sub-conversation.
 *
 *  `<synthetic>` rows (compaction markers, error stubs) are skipped so they can't
 *  collapse the bar to 0%. Cost dedups by message.id (one model turn is emitted as
 *  N JSONL rows sharing a message.id when it has N parallel tool_use blocks). */
export function computeContextStats(
  entries: StatEntry[],
  isLiveSegment: boolean,
  tabModel: string | null | undefined,
  /** The active engine's live snapshot. The threshold is only a policy hint. */
  session?: { autoCompactAt?: number | null; contextWindowSize?: number | null; contextTokens?: number | null; contextPercent?: number | null; engine?: string; observedAt?: string } | null,
  /** Price table of an engine (default: the server's registry). */
  pricingOf: (engine: string) => PricingTable = enginePricing,
  /** Cost belongs to the whole session; context belongs to the selected segment. */
  costEntries: StatEntry[] = entries,
): ContextStats | null {
  let cumulativeCost = 0
  const engineCosts = new Map<string, EngineCost>()
  const engineCost = (engine: string): EngineCost => {
    const acc = engineCosts.get(engine) ?? { engine, usd: 0, unpricedTokens: 0 }
    engineCosts.set(engine, acc)
    return acc
  }
  // What engines reported themselves: it replaces the table's estimate.
  const reportedCosts = new Map<string, { usd: number; estimated: boolean }>()
  const projection = new EngineCostProjection()
  const groups = new Map<string, string>()
  const covered = new Set<string>()
  const legacy: LegacyUsageState = {}
  const legacyServices = new Set<string>()
  for (const entry of costEntries) {
    const service = legacyServiceUsage(legacy, entry)
    if (service) legacyServices.add(service)
    const observation = projection.accept(entry)
    if (projection.usage) groups.set(projection.usage.uuid, projection.usage.group)
    if (!observation) continue
    if (observation.group) covered.add(observation.group)
    const previous = reportedCosts.get(observation.engine)
    reportedCosts.set(observation.engine, {
      usd: (previous?.usd ?? 0) + observation.usd,
      estimated: Boolean(previous?.estimated || observation.estimated),
    })
  }
  let peakUsage: UsageBlock | null = null
  let peakUsedTokens = -1
  let peakModel: string | null = null
  let peakWindow = 0
  let latestUsage: UsageBlock | null = null
  let latestUsedTokens = -1
  let latestModel: string | null = null
  let latestWindow = 0
  const messageCosts = new Map<string, number>()
  for (const e of costEntries) {
    const engineLine = isEngineUsageLine(e)
    if (!engineLine && e.type !== 'assistant') continue
    const model = e.model ?? e.message?.model
    if (model === '<synthetic>') continue
    const usage = e.usage ?? e.message?.usage
    if (!usage) continue
    const modelId = typeof model === 'string' ? model : null
    if (engineLine) {
      const engine = lineEngine(e)
      const tokens = {
        input: usage.input_tokens ?? 0,
        cacheRead: usage.cache_read_input_tokens ?? 0,
        cacheWrite: usage.cache_creation_input_tokens ?? 0,
        output: usage.output_tokens ?? 0,
      }
      const usd = modelId ? apiEquivalentCost(pricingOf(engine), modelId, tokens, isLongOpenAiRequest(tokens), tierForModel) : null
      const acc = engineCost(engine)
      if (!e.uuid || !covered.has(groups.get(e.uuid) ?? '')) {
        acc.usd += usd ?? 0
        if (usd !== null) acc.tablePriced = true
        if (usd === null) acc.unpricedTokens += tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output
      }
    } else {
      const messageId = e.message?.id
      const cost = costForUsage(usage, tierForModel(modelId))
      if (messageId) {
        const previous = messageCosts.get(messageId) ?? 0
        cumulativeCost += Math.max(previous, cost) - previous
        messageCosts.set(messageId, Math.max(previous, cost))
      } else cumulativeCost += cost
    }
  }
  let lastCompact: { postTokens?: number } | null = null
  let compactTimestamp = Number.NaN
  let switchedSinceUsage = false
  // An engine's own count of its window (`system/engine_context`), newer than
  // the latest usage line: what the engine's /context shows and compacts by,
  // with the window it counts in (0: not named).
  let latestEngineContext: number | null = null
  let latestContextWindow = 0
  let latestContextTimestamp = Number.NaN

  for (const e of entries) {
    if ((e.isSidechain || e.subagentId) && e.type !== 'assistant') continue
    if (isLiveSegment && e.type === 'system' && e.subtype === 'compact_boundary') {
      // A completed compact invalidates previous Current occupancy immediately.
      // Synthetic summaries and hook errors are not newer model usage.
      lastCompact = e.compactMetadata ?? {}
      compactTimestamp = Date.parse(e.timestamp ?? '')
      latestUsage = null
      latestUsedTokens = -1
      latestEngineContext = null
      latestContextWindow = 0
      continue
    }
    if (isLiveSegment && e.type === 'system' && e.subtype === 'engine_switch') {
      const fromEngine = (e as { fromEngine?: unknown }).fromEngine
      if (typeof fromEngine === 'string' && fromEngine === e.engine) continue
      // The joining engine has its own window and has not answered yet: the
      // leaving engine's occupancy is not its context. Pending until it does.
      switchedSinceUsage = true
      latestUsage = null
      latestUsedTokens = -1
      latestEngineContext = null
      latestContextWindow = 0
      lastCompact = null
      continue
    }
    const counted = engineContextFactOf(e)
    if (counted !== null) {
      latestContextTimestamp = Date.parse(e.timestamp ?? '')
      latestEngineContext = counted.tokens
      latestContextWindow = counted.window ?? 0
      if (counted.tokens > peakUsedTokens && peakUsage) {
        peakUsedTokens = counted.tokens
        if (counted.window) peakWindow = counted.window
      }
      continue
    }
    const reported = engineCostOf(e)
    if (reported !== null) {
      continue
    }
    // Other engines: one `api_usage` line per model response; their item lines
    // carry no usage (shared/engine-accounting.ts). A plan bills them, so the
    // price is the API equivalent under the engine's registry table.
    const engineLine = isEngineUsageLine(e)
    if (!engineLine && e.type !== 'assistant') continue
    const model = e.model ?? e.message?.model
    if (model === '<synthetic>') continue
    const usage = e.usage ?? e.message?.usage
    if (!usage) continue
    const modelId = typeof model === 'string' ? model : null
    // Стоимость включает субагентов, их отдельное окно не меняет главный бар.
    if (e.isSidechain || e.subagentId || isServiceUsage(e) || (e.uuid && legacyServices.has(e.uuid))) continue
    const window = engineLine && typeof e.contextWindow === 'number' ? e.contextWindow : 0
    const used = effectiveInputTokens(usage)
    if (used > peakUsedTokens) {
      peakUsedTokens = used
      peakUsage = usage
      peakWindow = window
      if (modelId) peakModel = modelId
    }
    // Chronological input → last assignment is the newest real turn.
    switchedSinceUsage = false
    latestEngineContext = null
    latestContextWindow = 0
    latestContextTimestamp = Date.parse(e.timestamp ?? '')
    latestUsedTokens = used
    latestUsage = usage
    latestWindow = window
    if (modelId) latestModel = modelId
  }

  for (const [engine, own] of reportedCosts) {
    const acc = engineCost(engine)
    acc.usd += own.usd
    acc.reported = true
    acc.estimated = own.estimated
  }

  const snapshotAfterCompact = !lastCompact || Date.parse(session?.observedAt ?? '') > compactTimestamp
  // A delayed status line must not replace a newer journal observation, even
  // when that older snapshot explicitly says the occupancy is unknown.
  const snapshotAfterUsage = !Number.isFinite(latestContextTimestamp) || Date.parse(session?.observedAt ?? '') >= latestContextTimestamp
  const hasSnapshot = isLiveSegment && session?.contextTokens !== undefined && !switchedSinceUsage && snapshotAfterCompact && snapshotAfterUsage
  if (!peakUsage && !lastCompact && !engineCosts.size && latestEngineContext === null && !hasSnapshot) return null
  const useUsage = isLiveSegment ? (latestUsage ?? peakUsage) : peakUsage
  const useUsedTokens = isLiveSegment && latestUsedTokens >= 0 ? latestUsedTokens : peakUsedTokens
  const useModel = isLiveSegment ? (latestModel ?? peakModel) : peakModel
  // Archived segments retain their response/model window; a live token
  // snapshot is authoritative over the journal, which can arrive later.
  const valid = (n: number | null | undefined): number => (typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0)
  // codex reports its model's window with each response: exact, not a guess,
  // and it outranks the Claude CLI's auto-compact point and status-line window
  // (a chat switched from Claude still holds those; 25.8K of a 258K codex
  // window is 10%, not 3% of a 900K Claude compact point).
  // An engine's own count names its window too (agy: its status line's).
  const engineLimit = valid(
    isLiveSegment
      ? latestEngineContext !== null && latestContextWindow
        ? latestContextWindow
        : latestUsage
          ? latestWindow
          : peakWindow
      : peakWindow,
  )
  const cliLimit = isLiveSegment && (hasSnapshot || !engineLimit) ? valid(session?.contextWindowSize) : 0
  // Оценка по имени: у сессии ДВА источника модели, и легаси может застрять в
  // ЛЮБОМ из них (витки хранят opus-4-8 до апгрейда, а таб уже живой opus-5
  // после hot-switch — инцидент «100% при 510K»). Берём максимум окон обоих.
  const tabLimit = tabModel ? contextLimitForModel(tabModel) : 0
  const jsonlLimit = useModel ? contextLimitForModel(useModel) : 0
  const limit = cliLimit || engineLimit || Math.max(tabLimit, jsonlLimit) || contextLimitForModel(null)
  const modelForLimit = engineLimit
    ? (useModel ?? tabModel ?? '')
    : ((tabLimit >= jsonlLimit ? tabModel : useModel) ?? useModel ?? tabModel ?? '')
  let used: number | null = useUsedTokens >= 0 ? useUsedTokens : (useUsage ? effectiveInputTokens(useUsage) : null)
  let freshness: ContextStats['freshness'] = 'usage'
  if (isLiveSegment && lastCompact && !latestUsage) {
    const post = lastCompact.postTokens
    used = typeof post === 'number' && Number.isSafeInteger(post) && post >= 0 ? post : null
    freshness = used === null ? 'pending' : 'compact'
  }
  if (isLiveSegment && switchedSinceUsage) {
    used = null
    freshness = 'switch'
  }
  // After its usage line, after a compaction or a switch: the engine's own
  // count is the newest word on the window (agy: 30.7k where usage says 22.5k).
  if (isLiveSegment && latestEngineContext !== null) {
    used = latestEngineContext
    freshness = 'usage'
  }
  if (hasSnapshot) {
    used = contextOccupancy(session.contextTokens, limit) === null ? null : session.contextTokens!
    freshness = used === null ? 'pending' : 'usage'
  }
  const pct = contextOccupancy(used, limit)
  return {
    pct,
    used,
    limit,
    limitSource: cliLimit ? 'cli' : engineLimit ? 'engine' : 'model',
    autoCompactPercent: isLiveSegment ? contextOccupancy(session?.autoCompactAt, limit) : null,
    cost: cumulativeCost,
    engineCosts: [...engineCosts.values()],
    model: modelForLimit,
    freshness,
  }
}

/** One amount of the cost chip and the agent it belongs to. */
export interface CostPart {
  engine: string
  text: string
}

/** The chip's cost amounts, each with its agent (the chip draws the agent's
 *  icon before it: the same icons as the engine-switch dividers), and the
 *  tooltip. The chip text is only the icon and the amount; what an amount
 *  means lives in the tooltip, from the engine's price table. Claude lines
 *  (no engine field) show their API cost; every other engine's amount is the
 *  API-equivalent list price, or tokens where no price is published. */
export function costDisplay(
  s: Pick<ContextStats, 'cost' | 'engineCosts'>,
  list: readonly AgentEngineInfo[] = engines.value,
): {
  parts: CostPart[]
  /** The amounts as plain text (tooltips, logs). */
  text: string
  tooltip: string
} {
  const name = (engine: string) =>
    (list.find(info => info.id === engine) ?? KNOWN_ENGINES.find(info => info.id === engine))?.name ?? engine
  const parts: CostPart[] = []
  const notes: string[] = []
  if (s.engineCosts.length === 0 || s.cost > 0) {
    parts.push({ engine: LEGACY_ENGINE, text: formatCost(s.cost) })
    notes.push(`${name(LEGACY_ENGINE)} ${formatCost(s.cost)}: ${pricingNote(enginePricing(LEGACY_ENGINE, list))}`)
  }
  for (const c of s.engineCosts) {
    if (c.usd > 0 || c.unpricedTokens === 0) {
      parts.push({ engine: c.engine, text: formatCost(c.usd) })
      const note = c.reported
        ? `cost reported by ${name(c.engine)}${c.estimated ? ' (its estimate)' : ''}${c.tablePriced ? ` + ${pricingNote(enginePricing(c.engine, list))} for uncovered requests` : ''}`
        : pricingNote(enginePricing(c.engine, list))
      notes.push(`${name(c.engine)} ${formatCost(c.usd)}: ${note}`)
    }
    if (c.unpricedTokens > 0) {
      const tokens = formatTokenCount(c.unpricedTokens)
      parts.push({ engine: c.engine, text: `${tokens} tok` })
      notes.push(`${tokens} ${name(c.engine)} tokens of a model without a published API price`)
    }
  }
  return {
    parts,
    text: parts.map((p) => `${name(p.engine)} ${p.text}`).join(' · '),
    tooltip: notes.join(' · '),
  }
}

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K'
  return String(n)
}
