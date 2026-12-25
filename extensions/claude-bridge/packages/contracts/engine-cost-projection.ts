// Derived accounting only. Journals remain the immutable source; this state can
// be checkpointed with a reader's byte offset and rebuilt at any time.
import { engineCostOf, isEngineUsageLine, lineEngine } from './engine-accounting.js'
import type { LegacyUsageState } from './legacy-usage.js'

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
interface ConversationCost {
  maximum: number
  group: string
  tokens: number
  count: number
}
export interface CostState {
  conversations: Record<string, ConversationCost>
  legacyUsage?: LegacyUsageState
  titleSource?: 'custom' | 'ai' | 'fallback'
  /** Who asked last (the server's title-author.ts). */
  titleAsker?: 'own' | 'person' | 'other'
}
export interface UsageAssignment {
  uuid: string
  group: string
  tokens: number
}
export interface CostObservation {
  uuid: string
  engine: string
  timestamp: string
  usd: number
  estimated: boolean
  group: string
  tokens: number
  count: number
}

export class EngineCostProjection {
  readonly state: CostState
  private readonly seen = new Set<string>()
  usage: UsageAssignment | null = null
  constructor(state?: CostState) {
    this.state = state ?? { conversations: {} }
  }

  checkpoint() {
    return { state: this.state, seen: [...this.seen] }
  }

  static resume(saved: ReturnType<EngineCostProjection['checkpoint']>): EngineCostProjection {
    const projection = new EngineCostProjection(saved.state)
    for (const id of saved.seen) projection.seen.add(id)
    return projection
  }

  accept(line: CostLine): CostObservation | null {
    this.usage = null
    if (!isEngineUsageLine(line) && engineCostOf(line) === null) return null
    const engine = lineEngine(line)
    // /clear creates a new native conversation in the same Bridge session.
    const key = JSON.stringify([engine, line.conversationId ?? line.sessionId ?? ''])
    const state = Object.hasOwn(this.state.conversations, key)
      ? this.state.conversations[key]!
      : (this.state.conversations[key] = { maximum: 0, group: '', tokens: 0, count: 0 })
    if (line.uuid) {
      if (this.seen.has(line.uuid)) return null
      this.seen.add(line.uuid)
    }
    if (isEngineUsageLine(line) && line.uuid) {
      const u = line.usage ?? {}
      const tokens = (
        ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] as const
      ).reduce((sum, k) => sum + Math.max(0, u[k] ?? 0), 0)
      state.group ||= line.uuid
      state.tokens += tokens
      state.count++
      this.usage = { uuid: line.uuid, group: state.group, tokens }
      return null
    }
    const amount = engineCostOf(line)
    if (amount === null || !line.uuid) return null
    // Old records contain increments. New records explicitly contain the CLI's
    // cumulative total. A temporary zero/lower report never resets the maximum.
    const usd = line.costMode === 'cumulative' ? Math.max(0, amount - state.maximum) : amount
    state.maximum = line.costMode === 'cumulative' ? Math.max(state.maximum, amount) : state.maximum + amount
    // A stale/zero cumulative reading does not price pending requests.
    if (line.costMode === 'cumulative' && usd === 0) return null
    const { group, tokens, count } = state
    state.group = ''
    state.tokens = state.count = 0
    return {
      uuid: line.uuid,
      engine,
      timestamp: line.timestamp ?? '',
      usd,
      estimated: line.estimated === true,
      group,
      tokens,
      count,
    }
  }
}
