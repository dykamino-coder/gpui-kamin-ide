// Asks the server for the model lists the selector shows: when a chat connects,
// and again for a list whose request died with its chat.
import { useEffect, useLayoutEffect } from 'preact/hooks'
import { activeEngineRefusal } from '../../signals/engine-refusal'
import { engineSwitchByTab } from '../../signals/engine-switch'
import { askHost, canRead, onPageShown } from '../../lib/page-shown'
import { tabHibernation } from '../../signals/ui'
import { LEGACY_ENGINE, type AgentEngine, type AgentEngineInfo, type KaminBridgeApi } from '@kamin/bridge-contracts/types'
import {
  catalogRequest, catalogsLoading, engineAuth, engineCatalogs, orphanedCatalogs, releaseCatalogs, requestingCatalog, serverListsEngines,
} from '../../signals/agent'
import { activeTabId, tabs } from '../../signals/tabs'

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
  // У отказанного и у спящего чата нет своего сокета с обновлениями входа.
  // Проверяем только видимый чат. Упавший запуск пробуем один раз после смены
  // состояния, остальным достаточно самого состояния.
  const refusal = activeEngineRefusal.value
  const tab = tabs.value.find(t => t.id === tabId)
  const failed = tab?.status === 'error'
  const asleep = tab && tabConnected && tabHibernation.value.get(tab.id) === 'asleep'
  const idle = asleep || tab?.dormant || tab?.manuallyDisconnected
  const engine = tab?.engine ?? LEGACY_ENGINE
  // После отказа администратором сервер может оставить только историю
  // на открытом сокете, без исходного agent:preferences.
  const watch = listsEngines !== false && ((!!refusal && (asleep || refusal.kind !== 'limit'))
    || (!!idle && !engineAuth.value?.[engine]))
  useLayoutEffect(() => {
    if (!tabId || !watch) return
    let blocked = engineAuth.peek()?.[engine]?.loggedIn !== true
    let retried = false
    const current = () => activeTabId.peek() === tabId && !engineSwitchByTab.peek().has(tabId) && canRead()
    const check = () => { if (current()) ask(engine, true) }
    const stop = failed && engineAuth.subscribe(auth => {
      const state = auth?.[engine]?.loggedIn
      if (state === false) blocked = true
      if (!blocked || state !== true || retried || !current() || activeEngineRefusal.peek()?.engine !== engine) return
      retried = true
      askHost(() => bridge.retryStoredConversation(tabId))
    })
    check()
    const shown = onPageShown(check)
    const timer = setInterval(check, 30_000)
    return () => { if (stop) stop(); shown(); clearInterval(timer) }
  }, [tabId, watch, failed, engine])
  return ask
}
