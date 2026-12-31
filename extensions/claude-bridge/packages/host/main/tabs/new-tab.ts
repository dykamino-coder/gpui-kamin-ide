import path from 'path'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { TabCreation, TabHooks } from '@kamin/bridge-client/host'
import type { ConnectionConfig } from '../../shared/types'
import { rememberResume } from '../resume-identity'
import { ConnectionManager } from '../ws/kaminide-tab'
import { syncConfiguration } from './attach'
import { chatReaders, type Tab } from './tab'

export type ResumeConfig = ConnectionConfig & { conversationId: string; sessionLabel?: string }

/** A tab with its connection, not connected and not registered yet. */
export function newTab(
  host: { window: BrowserWindow; hooks: TabHooks<ConnectionManager>; label: string },
  config: ConnectionConfig,
  opts: TabCreation,
  tabId: string,
  resume?: ResumeConfig,
): Tab {
  const connection = new ConnectionManager(
    config,
    host.window,
    tabId,
    resume?.conversationId,
    opts.workspacePermission,
    opts.permissionSelection,
    host.hooks,
  )
  connection.prepareHookSnapshot = (explain) => syncConfiguration(config, false, explain)
  const tab: Tab = {
    id: tabId,
    restoredKey: opts.chatKey,
    chatRecord: () => chatReaders.get(host.hooks)?.(tabId),
    config,
    connection,
    label: host.label,
    folderName: config.cwd ? path.basename(config.cwd) : 'default',
    createdAt: opts.restored?.createdAt ?? new Date().toISOString(),
    ...(resume && { conversationId: resume.conversationId, sessionTitle: resume.sessionLabel }),
    engine: config.engine,
    model: config.model,
    effort: opts.restored?.effort ?? config.effort,
    waits: opts.restored?.manuallyDisconnected ? 'manual' : opts.dormant ? 'dormant' : opts.background ? undefined : 'syncing',
  }
  if (resume) {
    rememberResume(tab, resume.conversationId)
    connection.openToRead = !!opts.toRead
  }
  return tab
}
