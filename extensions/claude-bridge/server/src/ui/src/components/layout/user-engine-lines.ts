// Users list: the part of a user's totals that a plan bills (every engine whose
// registry price table is not Anthropic's). Its price is shown only as the API
// equivalent at the table's list prices, and tokens of a model with no
// published price stay tokens — never a guessed or another provider's rate.

import type { UserSummary } from '../../services/api-client'
import { formatCost, formatTokens } from '../../utils/formatters'
import { engineLabel } from '../../signals/engines'

/** One line per plan-billed engine with usage, in the server's order. */
export function apiEquivalentLines(u: UserSummary): Array<{ engine: string; text: string; tooltip: string }> {
  const lines: Array<{ engine: string; text: string; tooltip: string }> = []
  for (const [engine, c] of Object.entries(u.apiEquivalent ?? {})) {
    if (c.apiEquivalentUsd <= 0 && c.unpricedTokens <= 0) continue
    const name = engineLabel(engine)
    const parts: string[] = []
    const notes: string[] = []
    if (c.apiEquivalentUsd > 0) {
      parts.push(`≈${formatCost(c.apiEquivalentUsd)} API`)
      notes.push(`${name} ≈${formatCost(c.apiEquivalentUsd)}: ${c.note}.`)
    }
    if (c.unpricedTokens > 0) {
      parts.push(`${formatTokens(c.unpricedTokens)} tok`)
      notes.push(`${name}: no published API price for ${c.unpricedModels.join(', ')}: shown as tokens.`)
    }
    lines.push({ engine, text: parts.join(' + '), tooltip: notes.join(' ') })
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
