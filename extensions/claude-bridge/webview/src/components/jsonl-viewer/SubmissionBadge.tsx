import type { JSX } from 'preact'
import type { JsonlEntryData } from '../../types/jsonl'
import { submissions } from '../../signals/submissions'
import { activeTabId } from '../../signals/tabs'
import { OpenTerminalButton } from '../ui/OpenTerminalButton'
import { useBridge } from '../../hooks/useBridge'
import { resendUndelivered } from '../../lib/undelivered'
import { Button } from '../ui/Button'
import styles from './SubmissionBadge.module.css'
import { queueLabels, reserveQueueSlot } from './queue-labels'

export function SubmissionBadge({ entry }: { entry: JsonlEntryData }): JSX.Element | null {
  const bridge = useBridge()
  const tabId = activeTabId.value
  const item = tabId
    ? submissions.value
        .get(tabId)
        ?.find((i) => i.id === entry.submissionId || (entry.uuid !== undefined && i.uuid === entry.uuid))
    : undefined
  if (!item || !tabId) return null
  const read = item.state === 'read'
  const uncertain = item.state === 'uncertain'
  const queued = item.state === 'queued' || item.state === 'native'
  const reserved = reserveQueueSlot(tabId, item.id, queued || item.state === 'sending')
  if ((read && item.localResponse === undefined) || item.state === 'cancelled') {
    return reserved ? <span class={`submission-status ${styles.status}`} data-state={item.state} aria-hidden="true" /> : null
  }
  const words = queueLabels()
  const queue = submissions.value.get(tabId)?.filter(i => !i.committed && (i.state === 'queued' || i.state === 'native')) ?? []
  const position = queue.findIndex(i => i.id === item.id) + 1
  const allows = (name: NonNullable<typeof item.actions>[number]) => item.actions?.includes(name)
  const warning =
    allows('push') && item.warning === 'Waiting for the CLI to finish its current turn.'
      ? 'Queued for the next turn. Send now adds it to the current turn.'
      : item.warning
  const label =
    item.localResponse !== undefined
      ? 'Local'
      : read
        ? 'Read'
        : uncertain
          ? 'Unconfirmed'
          : item.state === 'sending'
            ? words.sending
            : item.state === 'fallback'
              ? 'Sent'
              : words.queued
  const explanation =
    warning ||
    (item.localResponse !== undefined
      ? 'Local CLI information; no model turn was started.'
      : read
        ? 'CLI has received this message in its conversation.'
        : item.state === 'native'
          ? 'Queued in CLI for its next step.'
          : item.state === 'sending'
            ? 'Delivering this message to CLI.'
            : 'Waiting for delivery to CLI.')
  const action = (name: 'cancel' | 'push' | 'interrupt' | 'dismiss') => bridge.submissionAction(tabId, item.id, name)
  return (
    <span class={`submission-status ${styles.status}`} data-submission-id={item.id} data-state={item.state}>
      <span class={styles.caption}>
        <span role="status" title={explanation}>
          {queued && <i class="far fa-clock" aria-hidden="true" />} {label}
          {queued && queue.length > 1 && ` · ${words.position(position, queue.length)}`}
        </span>
      {(item.state === 'queued' || item.state === 'sending' || uncertain) && warning && (
        <span class={styles.warning} role="status" title={warning}>
          {warning}
        </span>
      )}
      </span>
      <span class={styles.actions}>
      {!item.dialogEpoch && queued && (['push', 'interrupt', 'cancel'] as const).filter(allows).map(name => (
        <Button key={name} variant={name === 'push' ? 'primary' : 'ghost'} class={styles.action}
          title={words[`${name}Hint`]} onClick={() => action(name)}>{words[name]}</Button>
      ))}
      {item.dialogEpoch && (item.state === 'queued' || item.state === 'sending') && (
        <OpenTerminalButton primary class={styles.action} />
      )}
      {allows('dismiss') && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Close this unconfirmed receipt for all views; this does not cancel CLI delivery"
          onClick={() => action('dismiss')}
        >
          Dismiss
        </Button>
      )}
      {uncertain && item.retryable && allows('push') && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Check the transcript before retrying in the replacement CLI session"
          onClick={() => {
            if (!submissions.peek().get(tabId)?.includes(item) || item.committed) return
            if (!resendUndelivered(bridge, tabId, item.id)) action('push')
          }}
        >
          Retry
        </Button>
      )}
      {(!queued || item.dialogEpoch) && allows('cancel') && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Cancel this message before CLI delivery"
          onClick={() => action('cancel')}
        >
          Cancel
        </Button>
      )}
      {allows('close-dialog') && item.dialogEpoch && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Close the terminal input panel by sending Escape"
          onClick={() => bridge.submissionAction(tabId, item.id, 'close-dialog', item.dialogEpoch)}
        >
          Close panel in terminal (Esc)
        </Button>
      )}
      {(!queued || item.dialogEpoch) && allows('push') && !uncertain && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Deliver into the current turn without interrupting it"
          onClick={() => action('push')}
        >
          Send now
        </Button>
      )}
      {(!queued || item.dialogEpoch) && allows('interrupt') && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Interrupt the current turn and process the queued message"
          onClick={() => action('interrupt')}
        >
          Interrupt and send
        </Button>
      )}
      </span>
    </span>
  )
}
