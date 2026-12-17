// The Claude models the chat's selector offers (EngineDriver.listModels of the
// Claude driver). A resumed session can still run a model absent from this
// list; the client shows such an id as it is.
//
// Superseded versions are not offered: Opus 5.5, Sonnet 5.5 and Fable 5.2
// replace Opus 5, Sonnet 5 and Fable 5.1 outright.
import type { EngineModel } from './engine-driver'
import { observedCapacity, type NativeCapacity } from '../engine/native-capacity'

import { CLAUDE_MODELS } from '@kamin/bridge-contracts/claude-models'
export { CLAUDE_MODELS } from '@kamin/bridge-contracts/claude-models'

/** Runtime status wins for this exact model. Before the first turn, use the
 * same model catalog as the selector; never borrow another model's window. */
export function claudeNativeCapacity(id: string | null): NativeCapacity {
  const selected = id ?? CLAUDE_MODELS.find((entry) => entry.isDefault)!.model
  const observed = observedCapacity('claude', selected, 'command')
  if (observed.source === 'runtime') return observed
  return { ...(CLAUDE_MODELS.find((entry) => entry.model === selected)?.capacity ?? observed) }
}

export async function listClaudeModels(): Promise<EngineModel[]> {
  return CLAUDE_MODELS.map((entry) => ({ ...entry, reasoningEfforts: [...entry.reasoningEfforts] }))
}
