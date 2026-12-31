import { behindTabs } from '../../signals/jsonl-window'
import { tabLoadFailures } from '../../signals/tab-load'
import styles from './MissedRows.module.css'

/** The rows on the screen are not the end of the conversation. It lies over
 *  the end and takes no room: nothing moves as it comes and goes. */
export function MissedRows({ tabId }: { tabId: string | null | undefined }) {
  if (!tabId || !behindTabs.value.has(tabId)) return null
  return (
    <div class={styles.place} role="status">
      <div class={styles.note}>
        {tabLoadFailures.value.has(tabId) ? 'Newer messages are not loaded.' : 'Loading newer messages…'}
      </div>
    </div>
  )
}
