// ============================================================================
// Shared formatting utilities — single source of truth
// ============================================================================

/** Format token count: 1234 → "1.2K", 1234567 → "1.2M" */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

/** Format USD cost: ≥$1 → "$1.23", ≥$0.01 → "$0.05", >0 → "<$0.01", 0 → "$0" */
export function formatCost(cost: number): string {
  if (cost >= 0.01) return `$${cost.toFixed(2)}`
  if (cost > 0) return '<$0.01'
  return '$0'
}

export function formatUptime(ms: number): string {
  const d = Math.floor(ms / 86400000)
  const h = Math.floor((ms % 86400000) / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  const s = Math.floor((ms % 60000) / 1000)
  if (d > 0) return `${d}d ${h}h ${m}m`
  if (h > 0) return `${h}h ${m}m ${s}s`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
