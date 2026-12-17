import type { JSX } from 'preact'
import type { JsonlEntryData } from '../../types/jsonl'
import { submissions } from '../../signals/submissions'
import { activeTabId } from '../../signals/tabs'
import { OpenTerminalButton } from '../ui/OpenTerminalButton'
import { useBridge } from '../../hooks/useBridge'
import { resendUndelivered } from '../../lib/undelivered'
import { Button } from '../ui/Button'
import styles from './SubmissionBadge.module.css'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { queueLabels } from './queue-labels'
import { queueSlot } from './user-bubble-state'

export function SubmissionBadge({ entry, part = 'all' }: { entry: JsonlEntryData; part?: 'all' | 'caption' | 'actions' }): JSX.Element | null {
  const bridge = useBridge()
  const tabId = activeTabId.value
  const item = tabId
    ? submissions.value
        .get(tabId)
        ?.find((i) => i.id === entry.submissionId || (entry.uuid !== undefined && i.uuid === entry.uuid))
    : undefined
  const ref = useRef<HTMLSpanElement>(null)
  const queued = item?.state === 'queued' || item?.state === 'native'
  const pending = queued || item?.state === 'sending'
  const key = `${tabId}:${item?.id}`
  const reserved = queueSlot(key, pending)
  useLayoutEffect(() => {
    if (pending && ref.current) queueSlot(key, true, ref.current.getBoundingClientRect().width)
  })
  if (!item || !tabId) return null
  const read = item.state === 'read'
  const uncertain = item.state === 'uncertain'
  // A delivered message needs no caption: the bubble is dimmed until the CLI has it (module CSS).
  // A wait reason left on the receipt from before delivery no longer applies.
  const hidden = (read && item.localResponse === undefined) || item.state === 'cancelled'
  if (hidden && reserved === undefined) return null
  const words = queueLabels()
  const queue = submissions.value.get(tabId)?.filter(i => !i.committed && (i.state === 'queued' || i.state === 'native')) ?? []
  const position = queue.findIndex(i => i.id === item.id) + 1
  const available = (item as typeof item & { actions?: readonly string[] }).actions ?? []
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
    item.warning ||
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
    <span ref={ref} class={`submission-status ${styles.status} ${part === 'caption' ? styles.header : ''}`}
      data-submission-id={item.id} data-state={hidden ? 'read' : item.state}>
      {part !== 'actions' && <span class={styles.caption} role="status" title={explanation}>
        {!hidden && <>{queued && <i class="far fa-clock" aria-hidden="true" />} {label}
          {queued && position > 0 && <span>{words.position(position, queue.length)}</span>}</>}
      </span>}
      {part !== 'caption' && <span class={`submission-actions ${styles.actions}`} style={reserved !== undefined ? { minWidth: `${reserved}px` } : undefined}>
      {!hidden && <>
      {(item.state === 'queued' || item.state === 'sending' || uncertain) && item.warning && (
        <span class={styles.warning} role="status">
          {item.warning}
        </span>
      )}
      {item.dialogEpoch && (item.state === 'queued' || item.state === 'sending') && (
        <OpenTerminalButton primary class={styles.action} />
      )}
      {uncertain && !item.retryable && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Close this unconfirmed receipt for all views; this does not cancel CLI delivery"
          onClick={() => action('dismiss')}
        >
          Dismiss
        </Button>
      )}
      {uncertain && item.retryable && (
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
      {!queued && item.cancelable && (
        <Button
          variant="ghost"
          class={styles.action}
          title="Cancel this message before CLI delivery"
          onClick={() => action('cancel')}
        >
          Cancel
        </Button>
      )}
      {item.dialogEpoch && (item.state === 'queued' || item.state === 'sending') && (
        <Button
          variant="ghost"
          class={styles.action}
          onClick={() => bridge.submissionAction(tabId, item.id, 'close-dialog', item.dialogEpoch)}
        >
          Close panel in terminal (Esc)
        </Button>
      )}
      {queued && (['push', 'interrupt', 'cancel'] as const).filter(name => available.includes(name)).map(name => (
        <Button key={name} variant={name === 'push' ? 'primary' : 'ghost'} class={styles.action}
          title={words[`${name}Hint`]} onClick={() => action(name)}>{words[name]}</Button>
      ))}
      </>}
      </span>}
    </span>
  )
}
