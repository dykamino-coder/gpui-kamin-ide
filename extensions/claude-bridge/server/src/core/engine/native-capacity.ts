// Capacity belongs to a model of a driver. An unknown value is never replaced
// with the window of another model (including when switching to a smaller one).
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { autoCompactThreshold, NATIVE_OUTPUT_RESERVE_TOKENS } from '@kamin/bridge-contracts/auto-compact'

export interface NativeCapacity {
  windowTokens: number | null
  reserveTokens: number
  requestInputLimitTokens: number | null
  compact: 'command' | 'unsupported'
  automaticCompaction: 'proven' | 'unproven'
  source: 'catalog' | 'runtime' | 'unavailable'
}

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

/** Share of the compaction point a new session gets as history. The rest is for
 *  the instructions, the tools and the work after the switch, and covers the
 *  estimate: it counts code short by up to a third. */
const NEW_SESSION_SHARE = 0.5
/** Share of it up to which an engine goes on in the session it had. */
const KEPT_SESSION_SHARE = 0.8

/** Tokens at which a session of this model compacts itself. A model with no
 *  known window compacts at the setting all engines get from Bridge; a window
 *  or a limit of one request can only bring that point nearer. */
export function compactionPoint(capacity: NativeCapacity): number {
  const window = Math.min(...[capacity.windowTokens, capacity.requestInputLimitTokens].filter(positive))
  const room = window - capacity.reserveTokens
  // A window too small for the common setting has no point of its own.
  return Math.max(0, Math.min(autoCompactThreshold(window) || room, room))
}

/** Most history a new session starts with: it must not compact at once. */
export const nativePortionLimit = (capacity: NativeCapacity): number =>
  Math.floor(compactionPoint(capacity) * NEW_SESSION_SHARE)

/** Most a session may hold for its engine to go on in it after a switch. */
export const keptSessionLimit = (capacity: NativeCapacity): number =>
  Math.floor(compactionPoint(capacity) * KEPT_SESSION_SHARE)
