import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { stopTurn } from '../../lib/stop-turn'
import { linkLost } from '../../signals/lost-link'
import { dismissStop, stopMissed } from '../../signals/unheard-stop'
import { Button } from '../ui/Button'
import styles from './LoopWarning.module.css'

/** The person stopped the turn as the connection broke, and the agent works on. */
export function UnheardStopNotice({ bridge, tabId }: { bridge: KaminBridgeApi; tabId: string }) {
  if (!stopMissed(tabId) || linkLost(tabId)) return null
  return (
    <div class={styles.notice} role="alert" data-unheard-stop>
      <span>The connection was lost when you stopped the agent, and it is still working.</span>
      <div>
        <Button variant="danger" onClick={() => stopTurn(bridge, tabId)}>Stop</Button>
        <Button variant="ghost" onClick={() => dismissStop(bridge, tabId)}>Dismiss</Button>
      </div>
    </div>
  )
}
