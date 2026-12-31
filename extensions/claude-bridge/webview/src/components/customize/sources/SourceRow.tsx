import { ChoiceInput } from '../../ui/Field'
import field from '@kamin/bridge-ui/Field.module.css'
import type { JSX } from 'preact'
import type { SourceInfo, SourceItem } from '@kamin/bridge-contracts/extension-source'
import { Button } from '../../ui/Button'
import { formatReviewText } from '../hooks/hook-approval-display'
import { canBring, notesOf, sourceName, stateName } from './source-choice'
import styles from './Sources.module.css'

interface Props {
  item: SourceItem
  from: SourceInfo
  chosen: boolean
  /** The names of the chosen things that do not work without it. */
  needs: string[] | undefined
  busy: boolean
  /** Why it could not be given up. */
  refused: string | undefined
  onChoose: (on: boolean) => void
  onLeave: () => void
}

export function SourceRow({ item, from, chosen, needs, busy, refused, onChoose, onLeave }: Props): JSX.Element {
  const notes = notesOf(item, needs, from)
  return (
    <div class={styles.row} data-source-item={item.key}>
      <label class={styles.choice}>
        {canBring(item)
          ? <ChoiceInput class={field.compact}
              checked={chosen || !!needs}
              disabled={busy || (!!needs && !chosen)}
              onChange={event => onChoose(event.currentTarget.checked)}
            />
          : <i class={`fas ${item.state === 'same' ? 'fa-check' : 'fa-minus'} ${styles.mark}`} aria-hidden="true" />}
        <span class={styles.text}>
          <span class={styles.name}>{sourceName(item)}</span>
          {item.description && <span class={item.kind === 'hook' ? styles.command : styles.desc} title={item.description}>{formatReviewText(item.description)}</span>}
          {notes.length > 0 && <span class={styles.notes}>{notes.map(formatReviewText).join(' · ')}</span>}
          {item.error && <span class={styles.failure}>{item.partial ? 'Partly brought' : 'Was not brought'}: {item.error}</span>}
          {item.detail && <span class={styles.detail}>{item.detail}</span>}
          {refused && <span class={styles.failure} role="alert">Could not be given up: {refused}</span>}
        </span>
      </label>
      {stateName(item) && <span class={styles.state}>{stateName(item)}</span>}
      {item.error && <Button class={styles.leave} disabled={busy} onClick={onLeave} title={item.partial ? 'Keep the saved changes and dismiss this notice' : 'KBridge does without it and no longer reports it'}>
        {item.partial ? 'Dismiss' : "Don't bring"}
      </Button>}
    </div>
  )
}
