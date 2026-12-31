import type { JSX } from 'preact'
import type { SourceItem } from '@kamin/bridge-contracts/extension-source'
import { Button } from '../../ui/Button'
import { Strip } from '../../ui/Strip'
import { summaryOf } from './source-choice'
import q from '../Question.module.css'
import styles from './SourceOffer.module.css'

/** What a program has, kind by kind, in as many lines as one takes in at a glance.
 *  A line leads to its things in the list: what each one is and what a hook runs. */
export function SourceSummary({ items, disabled, onOpen }: {
  items: SourceItem[]
  disabled: boolean
  onOpen: (key: string) => void
}): JSX.Element {
  return (
    <div class={q.plate}>
      <Strip items="button" />
      {summaryOf(items, !disabled).map(({ title, icon, about, items: own }) => (
        <Button key={title} size="bare" class={`${q.entry} ${styles.kind}`} disabled={disabled} onClick={() => onOpen(own[0]!.key)}>
          <i class={`fas ${icon}`} aria-hidden="true" />
          <span class={styles.kindText}>
            <span class={styles.kindName}>{title} <span class={styles.size}>{own.length}</span></span>
            <span class={styles.about}>{about}</span>
          </span>
          <i class={`fas fa-chevron-right ${styles.open}`} aria-hidden="true" />
        </Button>
      ))}
    </div>
  )
}
