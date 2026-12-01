// agy's own default model — the model a chat's agy runs when Bridge named
// none — as its status line reports it (StatusLineData.model {id,
// display_name, effort}). One source for the chat that learns its model and
// for the engine card's "Default model".
import type { AgyModel } from './antigravity-catalog'

let observed: { id: string; at: number } | undefined

/** The model id the status line names, when it is one of `agy models`;
 *  undefined otherwise (agy 1.5.21 reports `model: null` before a turn). */
export function statusLineModel(info: unknown, models: readonly AgyModel[] | null | undefined): string | undefined {
  if (!info || typeof info !== 'object' || Array.isArray(info)) return undefined
  const id = (info as { id?: unknown }).id
  if (typeof id !== 'string' || !id || !models?.some((m) => m.id === id)) return undefined
  return id
}

/** Records the default model seen in a chat whose agy Bridge started without
 *  a model or effort of its own choice. */
export function observeAntigravityDefaultModel(id: string, now = Date.now()): void {
  observed = { id, at: now }
}

export function antigravityObservedDefaultModel(): { id: string; at: number } | undefined {
  return observed
}

export function resetAntigravityDefaultModelForTests(): void {
  observed = undefined
}
