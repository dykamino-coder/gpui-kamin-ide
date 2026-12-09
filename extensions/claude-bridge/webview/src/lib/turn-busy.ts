// One answer to "is a turn running in this tab" for every control that shows or
// stops it: the Stop button, the prompt's placeholder and the Escape key. They
// used to read the same signals with different defaults, so after a page reload
// mid-turn (no readiness reported yet) the bar showed Stop while Escape treated
// the tab as idle and did nothing.
import { tabPromptReady } from '../signals/connection'
import { tabWorking } from '../signals/ui'
import { tabs } from '../signals/tabs'

/** A tab without a live connection has no turn to stop; otherwise a prompt not
 *  known to be ready, or an engine reporting work, is a running turn. */
export function turnBusyFrom(
  status: string | undefined,
  promptReady: boolean | undefined,
  working: boolean | undefined,
): boolean {
  const connection = status ?? 'disconnected'
  if (connection === 'disconnected' || connection === 'error' || connection === 'connecting') return false
  return !(promptReady ?? false) || !!working
}

export function turnBusy(tabId: string | null | undefined): boolean {
  if (!tabId) return false
  return turnBusyFrom(
    tabs.value.find((tab) => tab.id === tabId)?.status,
    tabPromptReady.value.get(tabId),
    tabWorking.value.get(tabId),
  )
}
