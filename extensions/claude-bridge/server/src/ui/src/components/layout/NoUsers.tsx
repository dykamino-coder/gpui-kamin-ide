import { LoadFailed } from '../shared/LoadFailed'
import { refreshUsers, usersError, usersLoaded } from '../../signals/users-stats'
import styles from './RightSidebar.module.css'

/** In place of the list of users: there are none, or the server did not say. */
export function NoUsers() {
  if (usersError.value) return <LoadFailed what="the users" retry={refreshUsers} />
  if (!usersLoaded.value) return null
  return (
    <div class={styles.placeholder}>
      <div class={styles.placeholderIcon}>
        <i class="fa-solid fa-user-clock" />
      </div>
      <div class={styles.placeholderTitle}>No users yet</div>
      <div class={styles.placeholderText}>
        Users will appear here as they connect and send requests through the bridge
      </div>
    </div>
  )
}
