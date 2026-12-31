import { pauseStreamingForTab } from '../../signals/jsonl-streaming'
import { rememberCost } from '../../lib/recent-cost'
import { forgetModCapability } from '../../signals/submissions'
import { dropQueueOnEngineSwitch } from '../../signals/queue'
import { forgetOtherEngineUsage, setTabCost, setTabUsage } from '../../signals/session-usage'
import { receiveAgentPreferences, receiveEngineAccount, receiveEngineModels, receiveLegacyModels } from '../../signals/agent'
import { endEngineSwitch, engineSwitchSettledBy } from '../../signals/engine-switch'
import { sessionSettings } from '@kamin/bridge-contracts/session-settings'
import { LEGACY_ENGINE } from '@kamin/bridge-contracts/types'
import { activeTabId, tabs } from '../../signals/tabs'
import { recordEngineSwitch } from '../../signals/open-timeline'
import { pickedEffortByTab } from '../../signals/ui'
import { pickSettled } from '../../signals/waiting-pick'
import { showToast } from '../../signals/toasts'
import { terminalRegistry } from '../../signals/terminal-registry'
import { consolesHosted, restartColdOutput } from '../../signals/terminal-cold'
import { removeTabValue } from '../../signals/tab-value'
import { isClosedTab } from '../../signals/tab-connection-reconcile'
import type { Activity } from './activity'
import type { ListenerPage } from './page'

/** A session's agent: restarts, engines, plan usage and cost. */
export function listenToSession({ bridge, role }: ListenerPage, { forgetActivitySource }: Activity): () => void {
  // Session restarted (effort/model change) — reflect new model/effort on
  // the tab so dropdowns show the session's actual settings.
  const unsubSessionRestarted = bridge.onSessionRestarted((tabId: string, data) => {
    if (isClosedTab(tabId)) return
    const cur = tabs.peek().find(t => t.id === tabId)
    const settled = engineSwitchSettledBy(data, cur?.engine)
    if (settled) endEngineSwitch(tabId)
    pickSettled(tabId)
    const entry = terminalRegistry.get(tabId)
    // A model changed in place does not restart the PTY: clearing would throw
    // away the console's live scrollback for nothing (INC-2026-0053). Without
    // the field the sender is older, and that is a real restart.
    if (entry && data?.inPlace !== true) entry.needsClear = true
    else if (!entry && data?.inPlace !== true && consolesHosted()) restartColdOutput(tabId)
    if (data?.inPlace !== true) {
      pauseStreamingForTab(tabId)
      forgetActivitySource(tabId)
      recordEngineSwitch(tabId, data?.engineSwitch)
    }
    // Every panel hears this; only the chat panel tells the user once.
    const saidThere = data?.returns && activeTabId.peek() === tabId
    if (data?.engineNotice && role === 'chat' && !saidThere) showToast({ type: 'info', title: 'Agent', message: data.engineNotice, engine: data.engine })
    // A refusal may have no settings and arrive before the next list.
    const clearPick = settled && cur?.goesTo
    if (data && (clearPick || data.effort || data.model || data.engine)) {
      if (cur && data.engine && (cur.engine ?? LEGACY_ENGINE) !== data.engine) {
        removeTabValue(pickedEffortByTab, tabId)
        forgetModCapability(tabId)
        dropQueueOnEngineSwitch(tabId)
      }
      // The previous agent's plan windows and auto-compact point are not
      // this agent's: the status row starts empty for the new one.
      if (data.engine) forgetOtherEngineUsage(tabId, data.engine)
      if (!cur) return
      const next = sessionSettings(cur, data)
      if (clearPick || cur.effort !== next.effort || cur.model !== next.model || cur.engine !== next.engine)
        tabs.value = tabs.value.map(t => t.id === tabId ? { ...t, ...next, ...(clearPick && { goesTo: undefined }) } : t)
    }
  })

  // Agent engines: the registry and main agent, each engine's list, the
  // sign-in gate of a refused chat (its engine is the tab's).
  const unsubAgentPreferences = bridge.onAgentPreferences?.((_tabId: string, data) => receiveAgentPreferences(data)) ?? (() => {})

  const unsubEngineModels = bridge.onEngineModels?.((_tabId: string, data) => receiveEngineModels(data)) ?? (() => {})

  // A server older than engine:models answers the selector by codex:models.
  const unsubLegacyModels = bridge.onCodexModels?.((_tabId: string, data) => receiveLegacyModels(data)) ?? (() => {})

  const unsubCodexAuth = bridge.onCodexAuth?.((tabId: string, data) =>
    receiveEngineAccount(tabs.peek().find(tab => tab.id === tabId)?.engine, data)) ?? (() => {})

  // Live 5h / 7d limits + context fill from the CLI status line; the conversation's cost (server).
  const unsubSessionUsage = bridge.onSessionUsage((tabId: string, usage) => { if (!isClosedTab(tabId)) setTabUsage(tabId, usage) })

  const unsubSessionCost = bridge.onSessionCost?.((tabId: string, cost) => {
    if (isClosedTab(tabId)) return
    setTabCost(tabId, cost)
    rememberCost(tabs.peek().find(t => t.id === tabId), cost)
  }) ?? (() => {})

  return () => {
    unsubSessionRestarted()
    unsubAgentPreferences()
    unsubEngineModels()
    unsubLegacyModels()
    unsubCodexAuth()
    unsubSessionUsage()
    unsubSessionCost()
  }
}
