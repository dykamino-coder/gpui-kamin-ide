import { tabs } from '../../signals/tabs'
import { FolderName } from '../common/FolderName'
import notice from './LoopWarning.module.css'
import styles from './LostLinkNotice.module.css'

/** The folder of the chat is not there. The chat works all the same, so nothing is held
 *  back: the person is told where the agent works before the next message goes. */
export function FolderNotice({ tabId }: { tabId: string }) {
  const tab = tabs.value.find(({ id }) => id === tabId)
  if (!tab?.folderLost) return null
  const { reason, instead } = tab.folderLost
  return (
    <div class={`${notice.notice} ${styles.lost}`} role="status" aria-live="polite" data-folder-notice={reason}>
      <i class="fas fa-triangle-exclamation" aria-hidden="true" />
      <span>
        The folder <FolderName path={tab.cwd} /> {reason === 'gone' ? 'is gone' : 'is not available now, its disk may be disconnected'}.{' '}
        You can write here, but until it is back the agent works in <FolderName path={instead} name="your home folder" />.
      </span>
    </div>
  )
}
