import type { AgentEngine, KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { archivedViewTs, jsonlEntriesByTab } from '../signals/jsonl'
import { switchTurnSnapshot } from '../signals/switch-turn-snapshot'

export function switchChatEngine(
  bridge: Pick<KaminBridgeApi, 'changeModel'>, tabId: string, model: string, engine: AgentEngine,
): void {
  // The archived window belongs to an older turn. Use server delivery alone in that case.
  if (archivedViewTs(tabId) !== undefined) return bridge.changeModel(tabId, model, engine)
  bridge.changeModel(tabId, model, engine, switchTurnSnapshot(jsonlEntriesByTab.peek().get(tabId) ?? []))
}
