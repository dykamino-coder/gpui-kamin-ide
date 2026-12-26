// Users list: what each engine of a user cost, one line per engine with spend,
// the same for every engine of the registry. The amount is the engine's own
// figure where it reported one (agy), else its registry table's price; tokens
// of a model with no published price stay tokens — never a guessed or another
// provider's rate. What an amount means lives in the tooltip.

import { compactNumber } from '@kamin/bridge-contracts/number-format'
import type { EngineSpend, UserSummary } from '../../services/api-client'
import { formatCost } from '../../utils/formatters'
import { engineLabel } from '../../signals/engines'

export interface CostLine {
  engine: string
  text: string
  tooltip: string
}

/** What one engine's amount means, for tooltips. */
export function spendNote(engine: string, c: EngineSpend): string {
  const name = engineLabel(engine)
  const notes: string[] = []
  const table = c.usd - c.reportedUsd
  if (c.reportedUsd > 0)
    notes.push(
      `${name} ${formatCost(c.reportedUsd)}: cost reported by ${name}${c.estimated ? ' (its own estimate)' : ''}.`,
    )
  if (table > 0 || (c.usd === 0 && c.unpricedTokens === 0)) notes.push(`${name} ${formatCost(table)}: ${c.note}.`)
  if (c.estimatedModelTokens)
    notes.push(
      `${name}: ${compactNumber(c.estimatedModelTokens)} tokens named no model and are priced as the nearest response (estimate).`,
    )
  if (c.unpricedTokens > 0)
    notes.push(`${name}: no published API price for ${c.unpricedModels.join(', ')}: shown as tokens.`)
  return notes.join(' ')
}

/** Older servers: Claude's `cost` and the plan-billed engines' `apiEquivalent`. */
function legacyCosts(u: UserSummary): Record<string, EngineSpend> {
  const out: Record<string, EngineSpend> = {}
  if (u.cost > 0)
    out.claude = {
      usd: u.cost,
      reportedUsd: 0,
      estimated: false,
      unpricedTokens: 0,
      unpricedModels: [],
      pricesAsOf: null,
      note: 'session cost at Anthropic API prices',
      basis: 'Anthropic API prices',
    }
  for (const [engine, c] of Object.entries(u.apiEquivalent ?? {}))
    out[engine] = { ...c, usd: c.apiEquivalentUsd, reportedUsd: 0, estimated: false, basis: c.note }
  return out
}

/** One line per engine with spend, in the server's order. */
export function costLines(u: UserSummary): CostLine[] {
  const lines: CostLine[] = []
  for (const [engine, c] of Object.entries(u.costs ?? legacyCosts(u))) {
    if (c.usd <= 0 && c.unpricedTokens <= 0) continue
    const parts: string[] = []
    if (c.usd > 0) parts.push(formatCost(c.usd))
    if (c.unpricedTokens > 0) parts.push(`${compactNumber(c.unpricedTokens)} tok`)
    lines.push({ engine, text: parts.join(' + '), tooltip: spendNote(engine, c) })
  }
  return lines
}

export function engineTokensTooltip(u: UserSummary, total: number): string {
  const lines = [`Total tokens: ${total.toLocaleString()}`]
  for (const [engine, e] of Object.entries(u.engines ?? {})) {
    const t = e.tokens.input + e.tokens.output + e.tokens.cacheRead + e.tokens.cacheCreation
    lines.push(`${engineLabel(engine)}: ${t.toLocaleString()} tokens, ${e.responses} responses, ${e.sessions} sessions`)
  }
  return lines.join('\n')
}
