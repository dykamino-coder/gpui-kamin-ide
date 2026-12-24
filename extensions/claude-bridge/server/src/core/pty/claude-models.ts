// The Claude models the chat's selector offers (EngineDriver.listModels of the
// Claude driver). A resumed session can still run a model absent from this
// list; the client shows such an id as it is.
//
// The shared catalog also supplies the client before the first server reply.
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

/** The CLI's short names (`/model haiku`, `/model sonnet[1m]`) as the catalog's
 *  current model of that family; `opusplan` is a setting of the CLI itself. */
export function claudeModelAlias(name: string): string | undefined {
  if (name === 'opusplan') return name
  const wanted = name.replace(/\[1m\]$/, '')
  return CLAUDE_MODELS.find((entry) => entry.model === wanted || entry.model.split('-')[1] === wanted)?.model
}

export async function listClaudeModels(): Promise<EngineModel[]> {
  return CLAUDE_MODELS.map((entry) => ({ ...entry, reasoningEfforts: [...entry.reasoningEfforts] }))
}
