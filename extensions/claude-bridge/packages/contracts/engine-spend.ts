// What an engine cost, as the dashboard API reports it: one shape for every
// engine of the registry (server dashboard/controllers/engine-spend.ts computes
// it, the dashboard UI draws it). Shared by the server and the dashboard.

export interface EngineSpend {
  /** What the engine cost: its price table's amount plus its own figure. */
  usd: number
  /** Part of `usd` the engine reported itself (agy's status-line estimate). */
  reportedUsd: number
  /** The engine called its figure an estimate. */
  estimated: boolean
  /** Tokens of models without a published price, and those models. */
  unpricedTokens: number
  unpricedModels: string[]
  /** Tokens whose response named no model, priced as the nearest response's:
   *  an estimate. Absent when there are none and on older servers. */
  estimatedModelTokens?: number
  /** Date of the table's list prices; null for a table without one. */
  pricesAsOf: string | null
  /** What a table amount means (shared/engine-pricing.ts pricingNote). */
  note: string
  /** The same in a few words (pricingBasis). */
  basis: string
}

/** GET /api/dashboard/costs. */
export interface CostSeries {
  ready: boolean
  /** Percent of the one-time statistics build while it runs. */
  building?: number
  /** User-local calendar boundaries, expressed as UTC ISO timestamps. */
  since: string
  until?: string
  /** Each engine's spend over the period. */
  engines: Record<string, EngineSpend>
  /** UTC quarter-hour buckets (`YYYY-MM-DDTHH:mm`), buckets with spend only. */
  hours: Array<{ hour: string; engine: string; usd: number }>
}
