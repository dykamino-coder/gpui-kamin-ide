import { Button } from '../ui/Button'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { cliPanelHeld } from '../../lib/cli-panel'
import { linkLost } from '../../signals/lost-link'
import { tabs } from '../../signals/tabs'
import { hasPendingQuestion } from '../../signals/widgets'
import styles from './LoopWarning.module.css'

/** An idle CLI held by a panel it opened (`/cost` and the like: program status
 *  `blocked` with no turn) keeps the chat busy, and nothing else in the chat says
 *  why (INC-2026-0183). Name it and offer its close: Stop's path sends Escape
 *  to a CLI dialog outside a turn (claude-turn.ts `closeIdleDialog`). A question
 *  the chat itself shows (a widget) explains the wait already. */
export function CliPanelNotice({ bridge, tabId }: { bridge: KaminBridgeApi; tabId: string }) {
  const connected = !linkLost(tabId) && tabs.value.find((t) => t.id === tabId)?.status === 'connected'
  const held = cliPanelHeld(tabId)
  const asked = hasPendingQuestion(tabId)
  if (!connected || !held || asked) return null
  return (
    <div class={styles.notice} role="status" aria-live="polite" data-cli-panel-notice>
      <span>The CLI is waiting in a panel it opened, for example after /cost. Close it to continue.</span>
      <Button variant="danger" onClick={() => bridge.interruptSession(tabId)}>
        Close panel (Esc)
      </Button>
    </div>
  )
}
