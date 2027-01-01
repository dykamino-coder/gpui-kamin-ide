import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { commandStays } from '@kamin/bridge-client/transcript'
import { typedCommand } from '@kamin/bridge-submissions'
import type { JsonlEntryData } from '../../types/jsonl'
import { submissions } from '../../signals/submissions'
import { lostLink } from '../../signals/lost-link'
import { activeTabId } from '../../signals/tabs'
import { OpenTerminalButton } from '../ui/OpenTerminalButton'
import { useBridge } from '../../hooks/useBridge'
import { resendUndelivered } from '../../lib/undelivered'
import { returnToDraft } from '../../lib/draft-owner'
import { showToast } from '../../signals/toasts'
import { QUIET_MS, useLongWait } from '../../lib/wait-clock'
import { tabWorking } from '../../signals/ui'
import { Button } from '../ui/Button'
import styles from './SubmissionBadge.module.css'
import { queueLabels } from './queue-labels'

export function SubmissionBadge({ entry }: { entry: JsonlEntryData }): JSX.Element | null {
  const bridge = useBridge()
  const tabId = activeTabId.value
  const item = tabId
    ? submissions.value
        .get(tabId)
        ?.find((i) => i.id === entry.submissionId || (entry.uuid !== undefined && i.uuid === entry.uuid))
    : undefined
  // A command waits for no turn: it is in a queue only when its host says so.
  const command = !!item && typedCommand(item.text) !== undefined
  const queued = item?.state === 'native' || item?.state === 'queued' && !(command && item.unanswered)
  // Behind a running turn, or seen again after a while, it is known to wait.
  const [waits] = useState(() => !!tabId && !command && !!tabWorking.peek().get(tabId)
    || queued && !!item?.timestamp && Date.now() - Date.parse(item.timestamp) >= QUIET_MS)
  const stays = useLongWait(queued) || waits
  if (!item || !tabId) return null
  const read = item.state === 'read'
  const uncertain = item.state === 'uncertain'
  const allows = (name: NonNullable<typeof item.actions>[number]) => item.actions?.includes(name)
  const warning =
    allows('push') && item.warning === 'Waiting for the CLI to finish its current turn.'
      ? 'Queued for the next turn. Send now adds it to the current turn.'
      : item.warning
  // A delivered message needs no caption: the bubble is dimmed until the CLI has it (module CSS).
  // A wait reason left on the receipt from before delivery no longer applies.
  // A message sent into the running turn says so: it did not wait for the turn's end.
  const cutIn = !!item.cutIn && (read || item.state === 'sending')
  const hidden = (read && item.localResponse === undefined && !cutIn) || item.state === 'cancelled' || commandStays(item)
  if (hidden) return null
  // On its way it needs nothing from the person and is gone in a moment: it stands
  // below the bubble without a place of its own, so that the answer does not move.
  // A free agent takes a queued message at once: that is on its way too.
  const onItsWay = item.state === 'sending' || item.state === 'queued' && (!queued || command && !stays && !item.warning)
  const passing = (onItsWay || item.state === 'fallback' || (queued && !stays && !item.warning)) && !cutIn && !item.dialogEpoch && item.localResponse === undefined
  const words = queueLabels()
  // An answer of the model, not of a command: it has a name of its own and no kind.
  const aside = item.localResponseKind ? undefined : item.localResponseTitle
  const held = !!lostLink.value && !item.committed && (queued || onItsWay || item.state === 'fallback') && item.localResponse === undefined
  const queue = submissions.value.get(tabId)?.filter(i => !i.committed && (i.state === 'queued' || i.state === 'native') && !(i.unanswered && typedCommand(i.text) !== undefined)) ?? []
  const position = queue.findIndex(i => i.id === item.id) + 1
  const label =
    item.localResponse !== undefined
      ? aside ?? 'Local'
      : held
        ? words.noConnection
      : cutIn
        ? read ? words.cutIn : words.cutInWaits
      : read
        ? 'Read'
        : uncertain
          ? 'Unconfirmed'
          : onItsWay
            ? words.sending
            : item.state === 'fallback'
              ? 'Sent'
              : words.queued
  const explanation = held ? words.noConnectionHint :
    warning ||
    (item.localResponse !== undefined
      ? aside ? 'Asked beside the conversation: the agent does not keep it.' : 'Local CLI information; no model turn was started.'
      : cutIn
        ? words.cutInHint
      : read
        ? 'CLI has received this message in its conversation.'
        : item.state === 'native'
          ? 'Queued in CLI for its next step.'
          : onItsWay
            ? 'Delivering this message to CLI.'
            : 'Waiting for delivery to CLI.')
  const action = (name: 'cancel' | 'push' | 'interrupt' | 'dismiss') => bridge.submissionAction(tabId, item.id, name)
  return (
    <span class={`submission-status ${styles.status} ${passing ? styles.passing : ''}`} style={passing ? `--quiet:${QUIET_MS}ms` : undefined} data-submission-id={item.id} data-state={item.state}>
      <span class={styles.caption} role="status" title={explanation}>
        {queued && !onItsWay && <i class="far fa-clock" aria-hidden="true" />} {label}
        {queued && !onItsWay && !held && position > 0 && <span>{words.position(position, queue.length)}</span>}
      </span>
      <span class={`submission-actions ${styles.actions}`}>
      {(item.state === 'queued' || item.state === 'sending' || uncertain) && warning && (
        <span class={styles.warning} role="status">
          {warning}
        </span>
      )}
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
      {uncertain && allows('dismiss') && (
        <Button variant="ghost" class={styles.action}
          title="Copy the original draft. Check the conversation before sending it again."
          onClick={async () => {
            try {
              const draft = await bridge.submissionDraft(tabId, item.id)
              if (!submissions.peek().get(tabId)?.includes(item) || item.committed) return
              if (draft && returnToDraft(tabId, `submission:${item.id}:restore`, draft)) return
            } catch { /* A failed read leaves the receipt in place. */ }
            showToast({ type: 'error', title: 'Check the input', message: 'The message could not be added to the input again.' })
          }}>
          Return to input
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
      {(['push', 'interrupt', 'cancel'] as const).filter(name => allows(name) && (name !== 'push' || !uncertain)).map(name => (
        <Button key={name} variant={name === 'push' ? 'primary' : 'ghost'} class={styles.action}
          title={words[`${name}Hint`]} onClick={() => action(name)}>{words[name]}</Button>
      ))}
      </span>
    </span>
  )
}
