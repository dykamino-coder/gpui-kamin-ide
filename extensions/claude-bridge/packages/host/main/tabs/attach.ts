// How a tab gets its server connection: after the sync of its configuration, and
// a dormant one only when the user acts in it.
import type { ConnectionConfig } from '../../shared/types'
import { syncProjectData, syncUserData } from '../sync/sync-client'
import type { OpenTabs } from './open-tabs'
import type { Tab } from './tab'

/**
 * Sync user-level and project-level data to the bridge server.
 * Called before WS connect; debounced internally (60s).
 */
export async function syncConfiguration(config: ConnectionConfig, fresh = true): Promise<boolean> {
  if (!config.serverUrl || !config.token) return false
  try {
    // Refresh only this account and project. A forced publication queues
    // behind an older snapshot, and the socket handshake joins that refresh.
    const options = { force: fresh }
    const uploads = [syncUserData(config.serverUrl, config.token, options)]
    if (config.cwd) uploads.push(syncProjectData(config.serverUrl, config.token, config.cwd, options))
    const results = await Promise.allSettled(uploads)
    return results.every((result) => result.status === 'fulfilled' && result.value.ok)
  } catch {
    console.warn('[Bridge] Tab configuration sync failed')
    return false
  }
}

/** Connects a `syncing` tab. The sync takes seconds. A tab closed meanwhile (by the user, or by a token
 *  swap) must not connect: it would start a CLI that nothing ever closes. */
export function connectAfterSync(open: OpenTabs, tab: Tab): void {
  if (tab.waits !== 'syncing') return
  const connectIfAlive = () => {
    if (open.byId.get(tab.id) !== tab || tab.waits !== 'syncing') return
    tab.waits = undefined
    tab.connection.connect()
  }
  const sync = syncConfiguration(tab.config)
  // A reopened chat shows its history at once: its resume says the upload is
  // still running and the CLI starts after it (ConnectionManager.startSession).
  // A new chat's CLI starts with the create, so it waits for the upload.
  if (tab.conversationId) connectIfAlive()
  else sync.then(connectIfAlive, connectIfAlive)
}

/** First user act in a dormant tab: attach it to its conversation. False when
 *  the tab is gone or not dormant. */
export function wakeTab(open: OpenTabs, tabId: string, toRead = false): boolean {
  const tab = open.byId.get(tabId)
  if (tab?.waits !== 'dormant') return false
  tab.waits = 'syncing'
  tab.connection.openToRead = toRead
  tab.connection.setRendererMuted(!open.isDrawn(tabId))
  connectAfterSync(open, tab)
  open.tellListChanged()
  return true
}
