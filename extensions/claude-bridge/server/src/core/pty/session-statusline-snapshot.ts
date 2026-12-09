// Pure status-line snapshot parsing, shared by the runtime and its wire/UI contract tests.
import { parseStatusline } from '../server/utils/plan-usage'
import { autoCompactThreshold } from './auto-compact'
import { contextOccupancy } from '../../shared/context-occupancy'
import type { EngineContextFact } from '../../shared/engine-accounting'

export interface SessionUsageWindow {
  scope?: string
  id: string
  label: string
  percent: number
  resetsAt: string | null
}

/** Wire payload of `session:usage` (server → VSIX host → webview). */
export interface SessionUsage {
  windows: SessionUsageWindow[]
  contextPercent: number | null
  /** Present in token-based snapshots; null means the CLI supplied no valid count. */
  contextTokens?: number | null
  contextWindowSize: number | null
  /** Tokens at which the CLI auto-compacts this session (auto-compact.ts).
   *  Separate from the full-window CTX denominator. Null in a codex snapshot (codex reports its
   *  context window with each response). */
  autoCompactAt: number | null
  model: string | null
  effort: string | null
  observedAt: string
  /** When the shown 5h/7d windows were reported by a CLI: this snapshot, or
   *  the account's last report while this CLI has none (account-limits.ts). */
  limitsObservedAt?: string | null
  /** The account plan the windows belong to, as the engine reports it (the
   *  dashboard card shows the same value); absent when unknown. */
  plan?: string | null
  /** The agent the snapshot describes. The Claude status line leaves it out
   *  (clients read untagged as Claude); codex plan windows say `codex`. */
  engine?: 'claude' | 'codex' | 'antigravity'
}

/** The context fields of a snapshot from an engine's own count (one fact for
 *  every engine, shared/engine-accounting.ts). Unknown occupancy has no
 *  `contextTokens` and a null percent; a zero reading stays zero. `window` is
 *  the engine's window when the fact does not name one. */
export function engineContextUsage(
  fact: EngineContextFact | null,
  window: number | null = null,
): Pick<SessionUsage, 'contextPercent' | 'contextWindowSize' | 'contextTokens'> {
  const size =
    fact?.window ?? (typeof window === 'number' && Number.isSafeInteger(window) && window > 0 ? window : null)
  if (!fact) return { contextPercent: null, contextWindowSize: size }
  return { contextPercent: contextOccupancy(fact.tokens, size), contextTokens: fact.tokens, contextWindowSize: size }
}

function clean(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9._:@/[\]-]{1,160}$/.test(value) ? value : null
}

/** Sanitized result file → wire payload. Expired windows are dropped (the
 *  CLI drops them too once `resets_at` passes). */
export function parseSessionStatus(raw: unknown): SessionUsage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const data = raw as Record<string, unknown>
  const { windows } = parseStatusline(data)
  const context = data.context && typeof data.context === 'object' ? (data.context as Record<string, unknown>) : {}
  const pct = context.used_percentage
  const size = context.size
  const windowSize = typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? size : null
  return {
    windows: windows.map((w) => ({ id: w.id, label: w.label, percent: w.percent, resetsAt: w.resetsAt ?? '' })),
    contextPercent: Object.hasOwn(context, 'tokens')
      ? contextOccupancy(context.tokens, windowSize)
      : typeof pct === 'number' && Number.isFinite(pct) && pct >= 0 && pct <= 100
        ? Math.round(pct)
        : null,
    ...(Object.hasOwn(context, 'tokens')
      ? { contextTokens: contextOccupancy(context.tokens, windowSize) === null ? null : (context.tokens as number) }
      : {}),
    contextWindowSize: windowSize,
    autoCompactAt: autoCompactThreshold(windowSize),
    model: clean(data.model),
    effort: clean(data.effort),
    observedAt:
      windows[0]?.observedAt ?? (typeof data.observedAt === 'string' ? data.observedAt : new Date().toISOString()),
  }
}
