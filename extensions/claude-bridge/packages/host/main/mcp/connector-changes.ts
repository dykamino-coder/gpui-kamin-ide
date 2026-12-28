// The changes a person makes to the list of connectors: a new one, a changed
// one, one switched on or off, one removed. Each is saved first and shown after:
// ./own-connectors.ts, ./switched-off.ts, ./project-consent.ts.
import { randomUUID } from 'crypto'
import { bridgeHome } from '../bridge-home'
import type { ExternalMcpServerConfig, ExternalMcpServerInfo } from '../../shared/types'
import type { CatalogPublication } from './catalog-publication'
import type { Connections } from './connections'
import { mcpConnectionFingerprint, type LazyTools } from './lazy-tools'
import { deleteTokens } from './oauth-store'
import { addConnector, isOwnConnector, removeConnector, saveConnector } from './own-connectors'
import { awaitsConsent, type ProjectConsent } from './project-consent'
import { newServerState } from './server-state'
import type { SwitchedOff } from './switched-off'
import { serverIdentity } from './tool-views'
import type { McpServerState } from './transports/context'

interface ConnectorChangeDeps {
  servers: Map<string, McpServerState>
  connections: Connections
  switchedOff: SwitchedOff
  consent: ProjectConsent
  lazy: LazyTools
  publication: CatalogPublication
  askConsent(): void
  /** The manager is shut down: a file write may end after that. */
  disposed(): boolean
}

export class ConnectorChanges {
  constructor(private readonly deps: ConnectorChangeDeps) {}

  /** Save the resolved preset before launching it. Avoid replacing an existing
   *  user connector when discovery and Add run concurrently. */
  async addInstalledPreset(config: Omit<ExternalMcpServerConfig, 'id'>): Promise<ExternalMcpServerInfo> {
    const name = config.name.trim()
    const conflict = (other: string) => other.trim().toLowerCase() === name.toLowerCase()
    await addConnector({ ...config, name }, written => {
      if (this.deps.disposed() || !name) throw new Error('Connector unavailable')
      if (written.some(conflict) || [...this.deps.servers.values()].some(s => conflict(s.config.name)))
        throw new Error('A connector with that name already exists')
    })
    return this.addServer({ ...config, name }, true)
  }

  /** Add a new external MCP server. Throws when it could not be saved. */
  async addServer(config: Omit<ExternalMcpServerConfig, 'id'>, saved = false): Promise<ExternalMcpServerInfo> {
    const fullConfig: ExternalMcpServerConfig = {
      ...config,
      id: randomUUID(),
      autoDiscovered: config.autoDiscovered ?? true,
      sourceType: config.sourceType ?? 'user',
      sourcePath: config.sourcePath ?? bridgeHome().connectors,
    }
    if (!saved) await saveConnector(fullConfig, { create: true })

    await this.deps.switchedOff.set(fullConfig, !fullConfig.enabled)
    if (this.deps.disposed()) throw new Error('MCP manager is disposed')
    return this.publishSaved(fullConfig, this.current(fullConfig))
  }

  // A scan can refresh or rediscover the connector during either file write.
  private current(config: ExternalMcpServerConfig) {
    const key = serverIdentity(config)
    return [...this.deps.servers.values()].find(s => serverIdentity(s.config) === key)
  }

  private publishSaved(next: ExternalMcpServerConfig, found?: McpServerState): ExternalMcpServerInfo {
    const id = found?.config.id ?? next.id
    const enabled = !this.deps.switchedOff.has(next) && !awaitsConsent(next)
    let state = found
    if (!state || mcpConnectionFingerprint(state.config) !== mcpConnectionFingerprint(next) ||
        JSON.stringify(state.config.oauth) !== JSON.stringify(next.oauth)) {
      if (state) this.deps.connections.disconnect(id)
      state = newServerState({ ...next, id, enabled })
      this.deps.servers.set(id, state)
    } else state.config = { ...next, id, enabled }
    if (enabled) void this.deps.connections.connect(id)
    else this.deps.connections.disconnect(id)
    this.deps.publication.notifyChanged()
    return { ...state.config, status: state.status, tools: state.tools }
  }

  /** Remove a server */
  async removeServer(id: string): Promise<void> {
    const state = this.deps.servers.get(id)
    if (!state) return

    const { url, name } = state.config
    // First: one that stays in its file would be back at the next start.
    if (isOwnConnector(state.config)) await removeConnector(name)
    this.deps.connections.disconnect(id)
    this.deps.servers.delete(id)
    this.deps.lazy.forget(state.config)
    const forgotten = this.deps.switchedOff.forget(state.config)
    if (url) {
      try {
        await deleteTokens(url)
      } catch (error) {
        console.error(`[MCP OAuth] The sign-in of the removed connector "${name}" stays on disk:`, error)
      }
    }
    this.deps.publication.notifyChanged()
    // Explicit removal must reach live tabs even while another connector is
    // connecting. It has no process/exit callback when served from lazy cache.
    this.deps.publication.offerNow()
    await forgotten
  }

  /** Only user connectors are editable. A rename keeps the source metadata. */
  async updateServer(id: string, patch: Partial<Omit<ExternalMcpServerConfig, 'id'>>): Promise<ExternalMcpServerInfo | null> {
    const state = this.deps.servers.get(id)
    if (!state) return null
    const prev = state.config
    if (prev.sourceType === 'plugin' || prev.sourceType === 'project') return null

    const oldName = prev.name
    // Reject a rename that collides with a DIFFERENT server's name — both would
    // have the same key in `mcp.json` and one would be silently lost
    // on the next save/restart. The UI validates first, but guard here too.
    const newName = patch.name ?? oldName
    if (newName !== oldName) {
      for (const [otherId, s] of this.deps.servers) {
        if (otherId !== id && s.config.name === newName) return null
      }
    }
    // Merge editable fields; keep the id + how/where this server was sourced.
    const next = {
      ...prev, ...patch, id: prev.id, sourceType: prev.sourceType,
      sourcePath: prev.sourcePath, autoDiscovered: prev.autoDiscovered,
    }

    await saveConnector(next, { create: true, oldName })
    await Promise.all([this.deps.switchedOff.forget(prev), this.deps.switchedOff.set(next, !next.enabled)])
    const current = this.current(next) ?? this.current(prev)
    if (this.deps.disposed() || !current || !isOwnConnector(current.config)) return null
    return this.publishSaved(next, current)
  }

  /** Toggle server enabled/disabled */
  async toggleServer(id: string, enabled: boolean): Promise<void> {
    const config = this.deps.servers.get(id)?.config
    if (!config) return
    await Promise.all([enabled && this.deps.consent.allow(config), this.deps.switchedOff.set(config, !enabled)])
    const state = this.current(config)
    if (this.deps.disposed() || !state || state.config.sourceType !== config.sourceType ||
        state.config.consent?.key !== config.consent?.key ||
        this.deps.switchedOff.has(state.config) === enabled) return
    state.config = { ...this.deps.consent.resolve(state.config), enabled }
    if (state.config.consent) this.deps.askConsent()
    if (enabled) await this.deps.connections.connect(state.config.id)
    else this.deps.connections.disconnect(state.config.id)
    this.deps.publication.notifyChanged()
    this.deps.publication.offerNow()
  }
}
