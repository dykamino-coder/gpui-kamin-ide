import { behindTabs } from '../../signals/jsonl-window'
import { partialHistories, tabLoadFailures } from '../../signals/tab-load'
import { Button } from '../ui/Button'
import styles from './MissedRows.module.css'

/** The rows on the screen are not the end of the conversation, or may not be.
 *  While rows are on their way it lies over the end and takes no room: nothing
 *  moves as it comes and goes. One that stays leaves the last row readable. */
export function MissedRows({ tabId, onRetry }: { tabId: string | null | undefined; onRetry: (tabId: string) => void }) {
  if (!tabId) return null
  const partial = partialHistories.value.get(tabId)
  const behind = behindTabs.value.has(tabId)
  if (!behind && !partial) return null
  return (
    <div class={partial ? styles.stays : styles.place} role="status">
      <div class={styles.note}>
        {partial === 'unread' ? 'Messages may be missing: the server did not answer.'
          : partial ? 'Loading the rest of the chat…'
          : tabLoadFailures.value.has(tabId) ? 'Newer messages are not loaded.' : 'Loading newer messages…'}
        {partial && <Button size="compact" icon="fa-rotate" disabled={partial === 'reading'} onClick={() => onRetry(tabId)}>Try again</Button>}
      </div>
    </div>
  )
}
