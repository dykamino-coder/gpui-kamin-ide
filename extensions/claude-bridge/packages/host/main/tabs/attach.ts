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
export async function syncConfiguration(config: ConnectionConfig, fresh = true, explain?: (advice: string) => void): Promise<boolean> {
  if (!config.serverUrl || !config.token) return false
  try {
    // Refresh only this account and project. A forced publication queues
    // behind an older snapshot, and the socket handshake joins that refresh.
    const options = { force: fresh }
    const uploads = [syncUserData(config.serverUrl, config.token, options)]
    if (config.cwd) uploads.push(syncProjectData(config.serverUrl, config.token, config.cwd, options))
    const results = await Promise.allSettled(uploads)
    const failed = results.find((result) => result.status === 'rejected' || !result.value.ok)
    if (!failed) return true
    explain?.(failed.status === 'rejected'
      ? 'Cannot read workspace settings. Check file access and permissions.'
      : failed.value.advice ?? 'Workspace sync failed. Check the Bridge connection.')
    return false
  } catch {
    console.warn('[Bridge] Tab configuration sync failed')
    return false
  }
}

/** Start collecting while the socket opens. TabStart joins this publication,
 *  holds create (or only the CLI on resume) and reports slow or failed work.
 *  A late result never opens a second socket or resurrects a closed tab. */
export function connectAfterSync(open: OpenTabs, tab: Tab): void {
  if (open.byId.get(tab.id) !== tab || tab.waits !== 'syncing') return
  void syncConfiguration(tab.config)
  tab.waits = undefined
  tab.connection.connect()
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
