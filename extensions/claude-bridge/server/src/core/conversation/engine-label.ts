import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { engineDisplayName } from '../engine/engines'
import { engineModelName } from '../engine/model-names'

/** How a switch divider names where the chat went: the engine's name of the
 *  model (its catalog, engine/model-names.ts), else the id, else the engine. */
export function engineLabel(engine: AgentEngineId, model: string | null): string {
  return engineModelName(engine, model) ?? model ?? engineDisplayName(engine)
}
