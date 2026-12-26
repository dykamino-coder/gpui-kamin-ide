import type { JSX } from 'preact'
import { failureLabel } from '@kamin/bridge-contracts/transport-failure'
import { refusalLabel } from '../../lib/connection-refusal'
import { tabs } from '../../signals/tabs'
import { HistoryLoading } from './HistoryLoading'
import { Button } from '../ui/Button'
import styles from './JsonlViewer.module.css'

/** Why the chat shows no history, each with the one act that resolves it:
 *  - `failed` — a replay that did not arrive; Retry asks again.
 *  - `unknown-tab` — KaminIDE no longer holds the chat; Close drops it.
 *  - `offline` — not a failure: the history is on the Bridge server and the
 *    chat is offline until it connects; Load history connects it.
 *  The action is the product's Button: the bare `<button class="btn …">` this
 *  replaced matched no stylesheet and rendered as the browser's default. */
export type HistoryLoadKind = 'failed' | 'unknown-tab' | 'offline' | 'reconnecting'

const COPY: Record<HistoryLoadKind, { icon: string; title: string; action: string; actionIcon: string; variant: 'primary' | 'secondary' }> = {
  reconnecting: { icon: 'fa-cloud', title: 'Reconnecting to Bridge', action: 'Reconnect now', actionIcon: 'fa-rotate', variant: 'secondary' },
  failed: { icon: 'fa-triangle-exclamation', title: 'History not loaded', action: 'Retry', actionIcon: 'fa-rotate', variant: 'secondary' },
  'unknown-tab': { icon: 'fa-triangle-exclamation', title: 'History not loaded', action: 'Close', actionIcon: 'fa-xmark', variant: 'secondary' },
  offline: { icon: 'fa-cloud', title: 'History not loaded yet', action: 'Load history', actionIcon: 'fa-cloud-arrow-down', variant: 'primary' },
}

export function HistoryLoadState({ tabId, reason, kind, pct, calm, onAction }: {
  tabId: string | null
  pct?: number
  /** The chat may as well be empty: loading is named only when it takes time. */
  calm?: boolean
  reason?: string
  kind: HistoryLoadKind
  onAction: (reconnect: boolean) => void
}): JSX.Element {
  // Show a scheduled reconnect as soon as it is known, unless the host is
  // already delivering history. Keep this subscription out of JsonlViewer.
  const tab = tabs.value.find(t => t.id === tabId)
  const retrying = kind === 'failed' && pct === undefined && tab?.status === 'connecting' && !!tab.retryAttempt
  if (!reason && !retrying) return <HistoryLoading tabId={tabId} pct={pct} calm={calm} />
  const copy = COPY[retrying ? 'reconnecting' : kind]
  const detail = retrying
    ? tab.refusal ? refusalLabel(tab.refusal)
      : tab.transportFailure ? failureLabel(tab.transportFailure) + ' Retrying automatically.'
      : 'Bridge is retrying automatically. Check the server address and make sure the server is running.'
    : reason
  return (
    <div class={styles.empty} role={kind === 'offline' ? 'status' : 'alert'}>
      <i class={`fas ${copy.icon}`} style="font-size:28px;color:var(--text-muted)" />
      <span style="color:var(--text-muted);font-size: var(--fs-md);font-weight:500">{copy.title}</span>
      <span style="color:var(--text-disabled);font-size:var(--fs-xs);text-align:center;max-width:280px;line-height:1.5">
        {detail}
      </span>
      <Button variant={copy.variant} icon={copy.actionIcon} onClick={() => onAction(retrying)}>
        {copy.action}
      </Button>
    </div>
  )
}
