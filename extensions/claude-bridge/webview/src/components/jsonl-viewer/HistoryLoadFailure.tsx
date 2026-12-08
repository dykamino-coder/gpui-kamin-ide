import type { JSX } from 'preact'
import { Button } from '../ui/Button'
import styles from './JsonlViewer.module.css'

/** Why the chat shows no history, each with the one act that resolves it:
 *  - `failed` — a replay that did not arrive; Retry asks again.
 *  - `unknown-tab` — KaminIDE no longer holds the chat; Close drops it.
 *  - `offline` — not a failure: the history is on the Bridge server and the
 *    chat is offline until it connects; Load history connects it.
 *  The action is the product's Button: the bare `<button class="btn …">` this
 *  replaced matched no stylesheet and rendered as the browser's default. */
export type HistoryLoadKind = 'failed' | 'unknown-tab' | 'offline'

const COPY: Record<HistoryLoadKind, { icon: string; title: string; action: string; actionIcon: string; variant: 'primary' | 'secondary' }> = {
  failed: { icon: 'fa-triangle-exclamation', title: 'History not loaded', action: 'Retry', actionIcon: 'fa-rotate', variant: 'secondary' },
  'unknown-tab': { icon: 'fa-triangle-exclamation', title: 'History not loaded', action: 'Close', actionIcon: 'fa-xmark', variant: 'secondary' },
  offline: { icon: 'fa-cloud', title: 'History not loaded yet', action: 'Load history', actionIcon: 'fa-cloud-arrow-down', variant: 'primary' },
}

export function HistoryLoadFailure({ reason, kind, onAction }: {
  reason: string
  kind: HistoryLoadKind
  onAction: () => void
}): JSX.Element {
  const copy = COPY[kind]
  return (
    <div class={styles.empty} role={kind === 'offline' ? 'status' : 'alert'}>
      <i class={`fas ${copy.icon}`} style="font-size:28px;color:var(--text-muted)" />
      <span style="color:var(--text-muted);font-size: var(--fs-md);font-weight:500">{copy.title}</span>
      <span style="color:var(--text-disabled);font-size:var(--fs-xs);text-align:center;max-width:280px;line-height:1.5">
        {reason}
      </span>
      <Button variant={copy.variant} icon={copy.actionIcon} onClick={onAction}>
        {copy.action}
      </Button>
    </div>
  )
}
