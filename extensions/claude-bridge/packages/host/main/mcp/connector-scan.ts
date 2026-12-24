// Looking for connectors: of the installed plugins, of the user (~/.claude.json)
// and of the open chats' folders with their own plugins. What is found replaces
// what was found before; a connector that did not change keeps its connection.
import os from 'os'
import path from 'path'
import type { ExternalMcpServerConfig } from '../../shared/types'
import type { Connections } from './connections'
import type { ConnectorFile } from './connector-file'
import { discoverFromClaudeJsonAsync, discoverPluginConfigs } from './discovery'
import { mcpConnectionFingerprint } from './lazy-tools'
import { awaitsConsent, type ProjectConsent } from './project-consent'
import { discoverFolders } from './project-plugins'
import { newServerState } from './server-state'
import type { SwitchedOff } from './switched-off'
import { serverIdentity, type ToolViews } from './tool-views'
import type { McpServerState } from './transports/context'

export interface ScanHost {
  servers: Map<string, McpServerState>
  views: ToolViews
  consent: ProjectConsent
  switchedOff: SwitchedOff
  file: ConnectorFile
  connections: Connections
  /** The set of connectors is new. */
  found(): void
  /** Connects the enabled ones that `wanted` picks. */
  connect(wanted: (state: McpServerState) => boolean): Promise<void>
}

export class ConnectorScan {
  private disposed = false
  /** Folders of the open chats, whose own connectors are scanned for. */
  private readonly folders = new Set<string>()
  /** One scan at a time: each reads the folders open when it begins. */
  private last: Promise<unknown> = Promise.resolve()
  /** Until the first scan (`run`) the folders are only noted. */
  private started = false
  private again = false

  constructor(private readonly host: ScanHost) {}

  /** A chat with this folder opened. An open folder is scanned again too: its
   *  files may have changed since the last chat. */
  addFolder(folder: string): void {
    if (!folder) return
    this.folders.add(folder)
    this.rescan()
  }

  /** The folder's last chat closed: its own connectors stop. */
  removeFolder(folder: string): void {
    if (this.folders.delete(folder)) this.rescan()
  }

  run(): Promise<void> {
    this.started = true
    return this.queue(() => this.scan())
  }

  dispose(): void {
    this.disposed = true
  }

  private rescan(): void {
    if (!this.started || this.again) return
    this.again = true
    this.queue(() => {
      this.again = false
      return this.scan()
    }).then(() => this.host.connect(state => state.status === 'disconnected' && !state.error))
      .catch(error => console.error('[MCP] Looking for the connectors of an open folder failed:', error))
  }

  private queue<T>(scan: () => Promise<T>): Promise<T> {
    const next = this.last.then(scan, scan)
    this.last = next.catch(() => {}) // Reported to its caller; the next scan runs all the same.
    return next
  }

  private async scan(): Promise<void> {
    if (this.disposed) return
    const { servers, views, consent, switchedOff, connections } = this.host
    // An edit still being written would come back from the file as it was before.
    await this.host.file.settled()
    const [plugins, user, { scopes, hidden }] = await Promise.all([
      discoverPluginConfigs(),
      discoverFromClaudeJsonAsync(path.join(os.homedir(), '.claude')),
      discoverFolders(this.folders),
    ])
    if (this.disposed) return
    const found = new Map<string, ExternalMcpServerConfig>()
    for (const entry of [...plugins, ...user, ...[...scopes.values()].flat()]) {
      const config = consent.resolve(entry)
      const identity = serverIdentity(config)
      if (!found.has(identity)) found.set(identity, { ...config, enabled: config.enabled && !awaitsConsent(config) && !switchedOff.has(config) })
    }
    views.setScopes(scopes, hidden)
    // A server whose connection did not change stays as it is: connected, with
    // the calls in flight, or given up. A changed one keeps its id, so that the
    // page's selection and an open edit form stay on the same server.
    const previous = new Map([...servers].map(([id, state]) => [serverIdentity(state.config), { id, state }]))
    for (const [identity, { id, state }] of previous) {
      const config = found.get(identity)
      if (!config && !state.config.autoDiscovered) continue
      if (config && config.enabled === state.config.enabled &&
          mcpConnectionFingerprint(config) === mcpConnectionFingerprint(state.config)) continue
      connections.disconnect(id)
      servers.delete(id)
    }
    for (const [identity, config] of found) {
      const id = previous.get(identity)?.id ?? config.id
      const state = servers.get(id)
      if (state) state.config = { ...config, id }
      else servers.set(id, newServerState({ ...config, id }))
    }
    this.host.found()
  }
}
