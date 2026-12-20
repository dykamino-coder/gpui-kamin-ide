import type { AgentEngine, KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { archivedViewTs, jsonlEntriesByTab } from '../signals/jsonl'
import { switchTurnSnapshot } from '../signals/switch-turn-snapshot'
import { engineInfo } from '../signals/agent'
import { beginEngineSwitch } from '../signals/engine-switch'

/** Continue the chat on another engine. Shown at once; a pick while a switch of the chat runs is not sent. */
export function switchChatEngine(
  bridge: Pick<KaminBridgeApi, 'changeModel'>, tabId: string, model: string, engine: AgentEngine,
): boolean {
  if (!beginEngineSwitch(tabId, engine, model, engineInfo(engine).name)) return false
  // The archived window belongs to an older turn. Use server delivery alone in that case.
  if (archivedViewTs(tabId) !== undefined) bridge.changeModel(tabId, model, engine)
  else bridge.changeModel(tabId, model, engine, switchTurnSnapshot(jsonlEntriesByTab.peek().get(tabId) ?? []))
  return true
}
