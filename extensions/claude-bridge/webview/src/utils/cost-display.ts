// What the cost chip of a chat says: the amounts, whose they are, how much of
// them the chat's agents spent, and in the tooltip what each amount means.
import { NEAREST_MODEL, type EngineCost } from '@kamin/bridge-contracts/conversation-cost'
import { pricingNote } from '@kamin/bridge-contracts/engine-pricing'
import { KNOWN_ENGINES, LEGACY_ENGINE, type AgentEngineInfo } from '@kamin/bridge-contracts/types'
import { engines } from '../signals/agent'
import { enginePricing, formatCost, type ContextStats } from './session-cost'

/** One amount of the cost chip and the agent it belongs to. */
export interface CostPart { engine: string; text: string }
/** What the cost chip shows while no engine has reported usage: unknown, never $0.00. */
export const NO_COST_DATA = 'no data'

/** The chip's cost amounts, each with its agent (the chip draws the agent's
 *  icon before it: the same icons as the engine-switch dividers), and the
 *  tooltip. What an amount means lives in the tooltip, from the engine's price
 *  table: Claude lines (no engine field) show their API cost; every other
 *  engine's amount is the API-equivalent list price, or tokens without one. */
export function costDisplay(
  s: Pick<ContextStats, 'cost' | 'engineCosts' | 'modelEstimated' | 'agents'>,
  list: readonly AgentEngineInfo[] = engines.value,
): {
  parts: CostPart[]
  /** The amounts as plain text (tooltips, logs). */
  text: string
  tooltip: string
  /** How much of it the chat's agents spent. */
  agents?: string
} {
  if (s.cost === 0 && !s.engineCosts.length) return { parts: [], text: NO_COST_DATA, tooltip: 'No usage reported in this conversation yet' }
  const name = (engine: string) =>
    (list.find(info => info.id === engine) ?? KNOWN_ENGINES.find(info => info.id === engine))?.name ?? engine
  const parts: CostPart[] = []
  const notes: string[] = []
  if (s.engineCosts.length === 0 || s.cost > 0) {
    parts.push({ engine: LEGACY_ENGINE, text: formatCost(s.cost) })
    notes.push(`${name(LEGACY_ENGINE)} ${formatCost(s.cost)}: ${pricingNote(enginePricing(LEGACY_ENGINE, list))}${s.modelEstimated ? ` (${NEAREST_MODEL})` : ''}`)
  }
  for (const c of s.engineCosts) {
    if (c.usd > 0 || c.unpricedTokens === 0) {
      parts.push({ engine: c.engine, text: formatCost(c.usd) })
      const note = c.reported
        ? `cost reported by ${name(c.engine)}${c.estimated ? ' (its estimate)' : ''}${c.tablePriced ? ` + ${pricingNote(enginePricing(c.engine, list))} for uncovered requests` : ''}`
        : pricingNote(enginePricing(c.engine, list))
      notes.push(`${name(c.engine)} ${formatCost(c.usd)}: ${note}${c.modelEstimated ? ` (${NEAREST_MODEL})` : ''}`)
    }
    if (c.unpricedTokens > 0) {
      const tokens = formatTokenCount(c.unpricedTokens)
      parts.push({ engine: c.engine, text: `${tokens} tok` })
      notes.push(`${tokens} ${name(c.engine)} tokens of a model without a published API price`)
    }
  }
  const agents = s.agents?.map(agentPart)
  if (agents) notes.push(`of it, agents: ${agents.map((text, i) => `${name(s.agents![i]!.engine)} ${text}`).join(', ')}`)
  return {
    parts,
    ...(agents ? { agents: agentsTotal(s.agents!) } : {}),
    text: parts.map((p) => `${name(p.engine)} ${p.text}`).join(' · '),
    tooltip: notes.join(' · '),
  }
}

function formatTokenCount(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K'
  return String(n)
}

function agentPart({ usd, unpricedTokens }: Pick<EngineCost, 'usd' | 'unpricedTokens'>): string {
  return [...(usd > 0 ? [formatCost(usd)] : []), ...(unpricedTokens > 0 ? [`${formatTokenCount(unpricedTokens)} tok`] : [])].join(' + ')
}

function agentsTotal(agents: readonly EngineCost[]): string {
  const sum = (of: (cost: EngineCost) => number) => agents.reduce((total, cost) => total + of(cost), 0)
  return agentPart({ usd: sum(cost => cost.usd), unpricedTokens: sum(cost => cost.unpricedTokens) })
}
