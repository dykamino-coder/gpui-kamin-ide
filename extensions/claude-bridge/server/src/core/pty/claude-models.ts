// The Claude models the chat's selector offers (EngineDriver.listModels of the
// Claude driver). A resumed session can still run a model absent from this
// list; the client shows such an id as it is.
//
// The shared catalog also supplies the client before the first server reply.
import type { EngineModel } from './engine-driver'
import { observedCapacity, type NativeCapacity } from '../engine/native-capacity'

import { CLAUDE_MODELS } from '@kamin/bridge-contracts/claude-models'
import { isSafeModelId } from '@kamin/bridge-contracts/model-id'
export { CLAUDE_MODELS } from '@kamin/bridge-contracts/claude-models'

/** Runtime status wins for this exact model. Before the first turn, use the
 * same model catalog as the selector; never borrow another model's window. */
export function claudeNativeCapacity(id: string | null): NativeCapacity {
  const selected = id ?? CLAUDE_MODELS.find((entry) => entry.isDefault)!.model
  const observed = observedCapacity('claude', selected, 'command')
  if (observed.source === 'runtime') return observed
  return { ...(CLAUDE_MODELS.find((entry) => entry.model === selected)?.capacity ?? observed) }
}

/** A name the catalog lacks. The CLI's short names (`haiku`, `sonnet[1m]`) are
 *  the catalog's current model of that family. A full `claude-…` id and
 *  `opusplan` are the CLI's to know: a model newer than this Bridge is usable. */
export function claudeModelAlias(name: string): string | undefined {
  const wanted = name.toLowerCase().replace(/\[1m\]$/, '')
  const listed = CLAUDE_MODELS.find((entry) => entry.model === wanted || entry.model.split('-')[1] === wanted)
  return listed?.model ?? (/^(claude-.+|opusplan$)/i.test(name) && isSafeModelId(name) ? name : undefined)
}

export async function listClaudeModels(): Promise<EngineModel[]> {
  return CLAUDE_MODELS.map((entry) => ({ ...entry, reasoningEfforts: [...entry.reasoningEfforts] }))
}
