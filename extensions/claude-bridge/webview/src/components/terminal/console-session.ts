import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { useBridge } from '../../hooks/useBridge'
import { askHost, canRead, onPageShown } from '../../lib/page-shown'
import { waitingForSessionSlot } from '../../lib/session-admission'
import { workspaceOnline } from '../../signals/connection'
import { engineInfo } from '../../signals/agent'
import { engineRefusal } from '../../signals/engine-refusal'
import { tabHibernation } from '../../signals/ui'

/** The canvas already limits Console to intersecting panels. A detached page or
 * a covered browser dock must not start an engine for a hidden chat. */
export function useConsoleShown(visible: boolean): boolean {
  const [shown, set] = useState(canRead)
  useLayoutEffect(() => onPageShown(() => set(true), () => set(false)), [])
  return visible && shown && workspaceOnline.value
}

/** Opening a console is an explicit request for a process, never a prompt.
 * The standalone Console can have missed the sleep event before it mounted.
 * A warm frame for an awake socket is a no-op. */
export function useConsoleSession(tab: TabInfo | undefined, visible: boolean) {
  const bridge = useBridge()
  const info = engineInfo(tab?.engine)
  const id = tab?.id
  const sleep = id ? tabHibernation.value.get(id) : undefined
  const refusal = engineRefusal(tab)
  const reason = !info.hasConsole ? `${info.name} has no console. Continue in chat.`
    : tab?.manuallyDisconnected ? 'Disconnected. Reconnect in the chat header.'
    : waitingForSessionSlot(tab) ? 'Session limit reached. Close another connected chat.'
    : refusal ? refusal.message
    : tab?.resumeNotFound ? 'This conversation could not be opened.'
    : tab?.status === 'error' ? tab.error || 'Console paused'
    : tab?.status === 'disconnected' && !tab.dormant ? 'Console disconnected. Reconnect in the chat header.'
    : undefined
  const connected = tab?.status === 'connected'
  const live = !reason && connected && !sleep && !tab?.dormant
  const watching = visible && !reason && connected
  useLayoutEffect(() => {
    if (!watching || !id || !canRead()) return
    askHost(() => bridge?.showConsole?.(id, true))
    return () => askHost(() => bridge?.showConsole?.(id, false))
  }, [watching, id])
  const asked = useRef<{ id: string; key: string } | undefined>(undefined)
  useLayoutEffect(() => {
    if (!visible || !id || reason) {
      asked.current = undefined
      return
    }
    if (!tab?.dormant && !connected) return
    if (sleep === 'waking') return
    const key = JSON.stringify([tab?.sessionId, tab?.dormant, sleep])
    const last = asked.current
    if (!canRead() || (last?.id === id && last.key === key)) return
    asked.current = { id, key }
    if (live && last?.id === id) return
    askHost(() => bridge?.warmSession?.(id))
  }, [visible, id, tab?.sessionId, tab?.dormant, connected, sleep, reason, live])
  return { live, reason, log: info.consoleLogOnly === true }
}
