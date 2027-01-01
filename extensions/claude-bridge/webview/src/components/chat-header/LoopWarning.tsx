import { Button } from '../ui/Button'
import { useState } from 'preact/hooks'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { loopObservation } from '../../signals/loop-observation'
import { tabJsonlLive } from '../../signals/agents'
import { archivedViewTs } from '../../signals/jsonl'
import { activeSegmentTsByTab } from '../../signals/compact-segments'
import { tabWaiting, tabActivity } from '../../signals/ui'
import { tabs } from '../../signals/tabs'
import { linkLost } from '../../signals/lost-link'
import { stopTurn } from '../../lib/stop-turn'
import { hasPendingQuestion } from '../../signals/widgets'
import { loopSignal } from '../../utils/loop-observation'
import styles from './LoopWarning.module.css'
import { addLatest } from '@kamin/bridge-contracts/keep-latest'

interface Props {
  bridge: KaminBridgeApi
  tabId: string
  connected: boolean
  working: boolean
}

// Keep connection/activity subscriptions out of the chat root.
export function LiveLoopWarning({ bridge, tabId }: Pick<Props, 'bridge' | 'tabId'>) {
  const connected = !linkLost(tabId) && tabs.value.find((t) => t.id === tabId)?.status === 'connected'
  const working = !!tabActivity.value.get(tabId)?.isWorking
  return <LoopWarning bridge={bridge} tabId={tabId} connected={connected} working={working} />
}

export function LoopWarning({ bridge, tabId, connected, working }: Props) {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set())
  const observation = loopObservation(tabId)
  const waiting = tabWaiting.value.get(tabId) || hasPendingQuestion(tabId)
  const live =
    connected &&
    working &&
    !waiting &&
    tabJsonlLive.value.has(tabId) &&
    archivedViewTs(tabId) === undefined &&
    !activeSegmentTsByTab.value.has(tabId)
  const reason = loopSignal(observation.current, Date.now(), live)
  const key = `${tabId}:${observation.current?.key ?? ''}`
  if (!reason || dismissed.has(key)) return null
  const dismiss = () =>
    setDismissed((previous) => {
      const next = new Set(previous)
      addLatest(next, key, 64)
      return next
    })
  const text =
    reason === 'repeated-errors'
      ? 'The same tool error has repeated at least 3 times.'
      : 'The same tool call has repeated at least 4 times.'
  return (
    <div class={styles.notice} role="status" aria-live="polite">
      <span>{text} You can interrupt if it seems stuck.</span>
      <div>
        <Button variant="danger"
          onClick={() => {
            dismiss()
            stopTurn(bridge, tabId)
          }}
        >
          Interrupt
        </Button>
        <Button variant="ghost" aria-label="Dismiss loop notice for this turn" onClick={dismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  )
}
