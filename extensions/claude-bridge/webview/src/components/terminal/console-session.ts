import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { useBridge } from '../../hooks/useBridge'
import { askHost, canRead, onPageShown } from '../../lib/page-shown'
import { waitingForSessionSlot } from '../../lib/session-admission'
import { consoleCheck } from '../../signals/connection'
import { engineInfo } from '../../signals/agent'
import { engineRefusal } from '../../signals/engine-refusal'
import { tabHibernation } from '../../signals/ui'

/** The canvas already limits Console to intersecting panels. A detached page or
 * a covered browser dock must not start an engine for a hidden chat. A lost
 * connection hides nothing: the console asks again when it is back. */
export function useConsoleShown(visible: boolean): boolean {
  const [shown, set] = useState(canRead)
  useLayoutEffect(() => onPageShown(() => set(true), () => set(false)), [])
  return visible && shown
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
  // A new host can have exactly the same connected tab. A reveal can also
  // land in the same render as a hide. Neither changes the tab or its status.
  const [visit, revisit] = useState(0)
  useLayoutEffect(() => {
    if (!visible) return
    const again = () => revisit(n => n + 1)
    const off = onPageShown(again)
    window.addEventListener('kamin-host-replaced', again)
    return () => {
      window.removeEventListener('kamin-host-replaced', again)
      off()
    }
  }, [visible])
  const check = visible ? consoleCheck.value : 0
  useLayoutEffect(() => {
    if (watching && id && canRead()) askHost(() => bridge?.showConsole?.(id, true))
  }, [watching, id, visit, check])
  useLayoutEffect(() => {
    if (!watching || !id) return
    return () => askHost(() => bridge?.showConsole?.(id, false))
  }, [watching, id])
  const asked = useRef<{ id: string; key: string; visit: number; check: number } | undefined>(undefined)
  useLayoutEffect(() => {
    if (!visible || !id || reason) {
      asked.current = undefined
      return
    }
    if (!tab?.dormant && !connected) return
    const last = asked.current
    const fresh = last?.visit !== visit || last.check !== check
    if (sleep === 'waking' && !fresh) return
    const key = JSON.stringify([tab?.sessionId, tab?.dormant, sleep])
    if (!canRead() || (!fresh && last?.id === id && last.key === key)) return
    asked.current = { id, key, visit, check }
    if (live && !fresh && last?.id === id) return
    askHost(() => bridge?.warmSession?.(id))
  }, [visible, id, tab?.sessionId, tab?.dormant, connected, sleep, reason, live, visit, check])
  return { live, reason, log: info.consoleLogOnly === true }
}
