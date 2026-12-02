// Derived accounting only. Journals remain the immutable source; this state can
// be checkpointed with a reader's byte offset and rebuilt at any time.
import { engineCostOf, isEngineUsageLine, lineEngine } from './engine-accounting'

export interface CostLine {
  type?: unknown
  subtype?: unknown
  engine?: unknown
  uuid?: string
  sessionId?: string
  conversationId?: string
  timestamp?: string
  costUsd?: unknown
  costMode?: string
  estimated?: boolean
  usage?: {
    input_tokens?: number
    output_tokens?: number
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
  }
  usageKind?: string
}
export interface CoveredUsage {
  uuid: string
  timestamp: string
  tokens: number
}
interface ConversationCost {
  maximum: number
  pending: CoveredUsage[]
  seen: string[]
}
export interface CostState {
  conversations: Record<string, ConversationCost>
}
export interface CostObservation {
  uuid: string
  engine: string
  timestamp: string
  usd: number
  estimated: boolean
  covered: CoveredUsage[]
}

export class EngineCostProjection {
  readonly state: CostState
  private readonly seen = new Map<string, Set<string>>()
  constructor(state?: CostState) {
    this.state = state ?? { conversations: {} }
  }

  accept(line: CostLine): CostObservation | null {
    if (!isEngineUsageLine(line) && engineCostOf(line) === null) return null
    const engine = lineEngine(line)
    // /clear creates a new native conversation in the same Bridge session.
    const key = JSON.stringify([engine, line.conversationId ?? line.sessionId ?? ''])
    const state = Object.hasOwn(this.state.conversations, key)
      ? this.state.conversations[key]!
      : (this.state.conversations[key] = { maximum: 0, pending: [], seen: [] })
    if (line.uuid) {
      let seen = this.seen.get(key)
      if (!seen) this.seen.set(key, (seen = new Set(state.seen)))
      if (seen.has(line.uuid)) return null
      seen.add(line.uuid)
      state.seen.push(line.uuid)
    }
    if (isEngineUsageLine(line) && line.uuid) {
      const u = line.usage ?? {}
      const tokens = (
        ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] as const
      ).reduce((sum, k) => sum + Math.max(0, u[k] ?? 0), 0)
      state.pending.push({ uuid: line.uuid, timestamp: line.timestamp ?? '', tokens })
      return null
    }
    const amount = engineCostOf(line)
    if (amount === null || !line.uuid) return null
    // Old records contain increments. New records explicitly contain the CLI's
    // cumulative total. A temporary zero/lower report never resets the maximum.
    const usd = line.costMode === 'cumulative' ? Math.max(0, amount - state.maximum) : amount
    state.maximum = line.costMode === 'cumulative' ? Math.max(state.maximum, amount) : state.maximum + amount
    const covered = state.pending.splice(0)
    return {
      uuid: line.uuid,
      engine,
      timestamp: line.timestamp ?? '',
      usd,
      estimated: line.estimated === true,
      covered,
    }
  }
}

/** Allocate a report only to usage it observed, at those requests' timestamps.
 * Token weighting is deterministic; a report without usage keeps its timestamp. */
export function costAllocations(cost: CostObservation): Array<{ uuid: string; timestamp: string; usd: number }> {
  if (!cost.covered.length) return [{ uuid: '', timestamp: cost.timestamp, usd: cost.usd }]
  const weight = cost.covered.reduce((n, u) => n + u.tokens, 0)
  let remaining = cost.usd
  return cost.covered.map((u, i) => {
    const usd =
      i === cost.covered.length - 1 ? remaining : cost.usd * (weight ? u.tokens / weight : 1 / cost.covered.length)
    remaining -= usd
    return { uuid: u.uuid, timestamp: u.timestamp || cost.timestamp, usd }
  })
}
