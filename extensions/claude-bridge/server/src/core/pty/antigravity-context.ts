// agy's own count of its context window, from its status line
// (StatusLineData.context_window), as the fact every engine adapter reports
// (shared/engine-accounting.ts EngineContextFact).
//
// Recorded agy 1.5.24 status lines:
//  - after a turn: used_percentage 2.9259681701660156 of context_window_size
//    1048576 (= 30681, its /context total; current_usage holds the model's
//    usage of the turn, 22477 input tokens);
//  - before any turn: used_percentage 0 of 1048576, current_usage null;
//  - while starting: context_window_size 0.
// The occupancy is the percentage of the window, not total_input_tokens: in
// Claude's status line that field is a running sum over the session.
import { engineContextFact, type EngineContextFact } from '@kamin/bridge-contracts/engine-accounting'

export interface AgyContextReading {
  /** The model's window agy names. */
  window: number
  /** What agy counts in it; null while it has measured nothing (current_usage null). */
  fact: EngineContextFact | null
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The reading of one status line's `context_window`; null: no window named. */
export function agyContextReading(contextWindow: unknown, compactAt?: number): AgyContextReading | null {
  if (!record(contextWindow)) return null
  const { used_percentage: percent, context_window_size: size } = contextWindow
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) return null
  if (!record(contextWindow.current_usage)) return { window: size, fact: null }
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100)
    return { window: size, fact: null }
  // From 1.5.30 percentages use the active compaction ceiling. Keep the
  // model's raw capacity separate for the next launch and history.
  const ceiling = compactAt ?? size
  if (!Number.isSafeInteger(ceiling) || ceiling <= 0) return { window: size, fact: null }
  return { window: size, fact: engineContextFact(Math.round((percent / 100) * Math.min(ceiling, size)), size) }
}
