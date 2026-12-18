import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { tabActivity, tabWaiting } from '../../signals/ui'
import { tabs } from '../../signals/tabs'
import { activeWidgets } from '../../signals/widgets'
import styles from './LoopWarning.module.css'

/** An idle CLI held by a panel it opened (`/cost` and the like: program status
 *  `blocked` with no turn) keeps the chat busy, and nothing else in the chat says
 *  why (INC-2026-0183). Name it and offer its close: Stop's path sends Escape
 *  to a CLI dialog outside a turn (claude-turn.ts `closeIdleDialog`). A question
 *  the chat itself shows (a widget) explains the wait already. */
export function CliPanelNotice({ bridge, tabId }: { bridge: KaminBridgeApi; tabId: string }) {
  const connected = tabs.value.find((t) => t.id === tabId)?.status === 'connected'
  const held = tabWaiting.value.get(tabId) === true && tabActivity.value.get(tabId)?.isWorking !== true
  const asked = activeWidgets.value.some((w) => !w.resolved && (!w.data?.tabId || w.data.tabId === tabId))
  if (!connected || !held || asked) return null
  return (
    <div class={styles.notice} role="status" aria-live="polite" data-cli-panel-notice>
      <span>The CLI is waiting in a panel it opened, for example after /cost. Close it to continue.</span>
      <button type="button" onClick={() => bridge.interruptSession(tabId)}>
        Close panel (Esc)
      </button>
    </div>
  )
}
