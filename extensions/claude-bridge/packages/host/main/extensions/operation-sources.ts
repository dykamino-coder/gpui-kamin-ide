// What the changes of extensions work with, and how one gets to the server.
import type { ExtensionDelivery, ExtensionKind } from '@kamin/bridge-contracts/extension-item'
import type { McpServerManager } from '../mcp/manager'
import { homeSyncSettings, type HomeSyncCategory } from '../sync/home-sync'
import { extensionsTouched } from './changes'
import type { ReceivedFolders } from './received-folder'
import type { Extensions } from './service'

export interface OperationSources {
  extensions: Pick<Extensions, 'refreshed'>
  received: Pick<ReceivedFolders, 'take' | 'lend'>
  folder: () => string | null
  connectors: Pick<McpServerManager, 'getServers' | 'addServer' | 'updateServer' | 'removeServer' | 'toggleServer' | 'testServer'>
  /** Starts anew what runs from plugins on this host. */
  restartPlugins: () => Promise<void>
  /** A server is set. */
  connected: () => boolean
  /** Sends everything to the server now. */
  sync: () => Promise<{ ok: boolean; error?: string }>
}

const CATEGORY: Partial<Record<ExtensionKind, HomeSyncCategory>> = { plugin: 'plugins', skill: 'skills', agent: 'agents', command: 'commands' }

export async function deliver(kind: ExtensionKind, { connected, sync }: Pick<OperationSources, 'connected' | 'sync'>): Promise<ExtensionDelivery> {
  extensionsTouched()
  const category = CATEGORY[kind]
  if (!category) return { state: 'not-needed' }
  if (!connected()) return { state: 'off', reason: 'No Bridge server is set.' }
  const { enabled, off } = homeSyncSettings()
  if (!enabled || off.includes(category)) return { state: 'off', reason: `Synced data leaves out ${enabled ? category : 'everything'}.` }
  const { ok, error } = await sync()
  return ok ? { state: 'accepted' } : { state: 'failed', reason: error ?? 'The server did not take it.' }
}
