import { pendingPlugins } from '../../signals/ui'
import { tabs } from '../../signals/tabs'
import styles from './LoopWarning.module.css'

export function PluginUpdateNotice({ tabId }: { tabId: string }) {
  if (!pendingPlugins.value.has(tabId) || tabs.value.find((t) => t.id === tabId)?.status !== 'connected') return null
  return (
    <div class={styles.notice} role="status">
      Plugin changes will apply when this chat is idle.
    </div>
  )
}
