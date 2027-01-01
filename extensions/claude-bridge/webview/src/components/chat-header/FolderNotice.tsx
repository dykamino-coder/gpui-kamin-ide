import { tabs } from '../../signals/tabs'
import { FolderName } from '../common/FolderName'
import notice from './LoopWarning.module.css'
import styles from './LostLinkNotice.module.css'

/** The folder of the chat is not there. A message can still be sent: the person is told
 *  before it that the agent has nowhere to run commands. */
export function FolderNotice({ tabId }: { tabId: string }) {
  const tab = tabs.value.find(({ id }) => id === tabId)
  if (!tab?.folderLost) return null
  return (
    <div class={`${notice.notice} ${styles.lost}`} role="status" aria-live="polite" data-folder-notice={tab.folderLost}>
      <i class="fas fa-triangle-exclamation" aria-hidden="true" />
      <span>
        The folder <FolderName path={tab.cwd} /> {tab.folderLost === 'gone' ? 'is gone' : 'is not available now, its disk may be disconnected'}.{' '}
        You can write here, but commands and project files are unavailable until it is back.
      </span>
    </div>
  )
}
