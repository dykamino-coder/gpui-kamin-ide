// Asks the server for the model lists the selector shows: when a chat connects,
// and again for a list whose request died with its chat.
import { useEffect } from 'preact/hooks'
import { askHost } from '../../lib/page-shown'
import type { AgentEngine, AgentEngineInfo, KaminBridgeApi } from '@kamin/bridge-contracts/types'
import {
  catalogRequest, catalogsLoading, engineCatalogs, orphanedCatalogs, releaseCatalogs, requestingCatalog, serverListsEngines,
} from '../../signals/agent'
import { tabs } from '../../signals/tabs'

/** Returns the request itself: false when it was not needed or cannot be made. */
export function useEngineCatalogs(
  bridge: KaminBridgeApi, tabId: string | null, tabConnected: boolean, engines: readonly AgentEngineInfo[],
): (id: AgentEngine, preferences: boolean) => boolean {
  const lost = orphanedCatalogs(tabs.value)
  const listsEngines = serverListsEngines.value
  function ask(id: AgentEngine, preferences: boolean): boolean {
    if (!tabId || catalogsLoading.peek().has(id)) return false
    const request = catalogRequest(id)
    if (!request) return false
    if (!(request === 'codex:models' ? bridge.requestCodexModels : bridge.requestEngineModels)) return false
    requestingCatalog(id, undefined, tabConnected ? tabId : undefined)
    askHost(() => request === 'codex:models' ? bridge.requestCodexModels?.(tabId) : bridge.requestEngineModels?.(tabId, id, preferences))
    return true
  }
  useEffect(() => {
    if (lost.length) releaseCatalogs(orphanedCatalogs(tabs.peek()))
    if (!tabId || !tabConnected) return
    let preferences = listsEngines === null
    for (const { id } of engines) {
      if (listsEngines === null && !lost.includes(id)) continue
      const cached = engineCatalogs.peek()[id]
      if (cached && !cached.error && !lost.includes(id)) continue
      if (ask(id, preferences)) preferences = false
    }
  }, [tabId, tabConnected, listsEngines, engines.map(info => info.id).join(), lost.join()])
  return ask
}
