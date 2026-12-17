// Capacity belongs to a model of a driver. An unknown value is never replaced
// with the window of another model (including when switching to a smaller one).
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'

export interface NativeCapacity {
  windowTokens: number | null
  reserveTokens: number
  requestInputLimitTokens: number | null
  compact: 'command' | 'unsupported'
  automaticCompaction: 'proven' | 'unproven'
  source: 'catalog' | 'runtime' | 'unavailable'
}

/** Bridge's existing output allowance, not an invented model window. */
export const NATIVE_OUTPUT_RESERVE_TOKENS = 20_000

export function unknownCapacity(compact: NativeCapacity['compact']): NativeCapacity {
  return {
    windowTokens: null,
    reserveTokens: NATIVE_OUTPUT_RESERVE_TOKENS,
    requestInputLimitTokens: null,
    compact,
    automaticCompaction: 'unproven',
    source: 'unavailable',
  }
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** The effective window is the catalog's normal window, not max_context_window
 * (which may require a different model/configuration and price). */
export function catalogCapacity(model: Record<string, unknown> | undefined): NativeCapacity {
  const capacity = unknownCapacity('command')
  if (!model || !positive(model.context_window)) return capacity
  const percent = model.effective_context_window_percent
  if (!positive(percent) || percent > 100) return capacity
  capacity.windowTokens = Math.floor((model.context_window * percent) / 100)
  capacity.source = 'catalog'
  return capacity
}

const observations = new Map<string, { at: number; window: number }>()
const MAX_AGE_MS = 10 * 60_000

/** Only validated CLI status for this exact engine/model may teach its window. */
export function observeNativeWindow(engine: AgentEngineId, model: string | null, window: unknown): void {
  if (model && positive(window)) observations.set(`${engine}\0${model}`, { at: Date.now(), window })
}

export function observedCapacity(
  engine: AgentEngineId,
  model: string | null,
  compact: NativeCapacity['compact'],
): NativeCapacity {
  const capacity = unknownCapacity(compact)
  const observation = model ? observations.get(`${engine}\0${model}`) : undefined
  if (observation && Date.now() - observation.at <= MAX_AGE_MS) {
    capacity.windowTokens = observation.window
    capacity.source = 'runtime'
  }
  return capacity
}

/** Maximum history in one portion, leaving room for tools, instructions and
 * compaction output. A per-request limit can only make that portion smaller. */
export function nativePortionLimit(capacity: NativeCapacity): number | null {
  if (!Number.isSafeInteger(capacity.reserveTokens) || capacity.reserveTokens < 0) return null
  const limits = [capacity.windowTokens, capacity.requestInputLimitTokens].filter((n) => n !== null)
  if (!limits.length || !limits.every(positive)) return null
  const limit = Math.min(...limits) - capacity.reserveTokens
  return limit > 0 ? limit : null
}
