// Changes to the extensions of this host. They run one after another, so two
// clients at once do not lose each other's entries, and each answers with how
// the extension is afterwards and whether the server took it.
import type { ExtensionChange, ExtensionDelivery, ExtensionInstallOptions, ExtensionKind, ExtensionSource } from '@kamin/bridge-contracts/extension-item'
import type { ExternalMcpServerConfig } from '@kamin/bridge-contracts/types'
import { switchComponent } from '../components/switched-off'
import type { McpServerManager } from '../mcp/manager'
import { isOwnConnector } from '../mcp/own-connectors'
import { installFolder, installListed, switchPlugin, toldInstalled, toldUninstalled, uninstallPlugin, updatePlugin } from '../plugins/operations'
import { homeSyncSettings, type HomeSyncCategory } from '../sync/home-sync'
import { extensionsTouched } from './changes'
import { connectorItems } from './connector-items'
import { recognize, refuseOversized, type ReceivedFolders } from './received-folder'
import { adoptSkill, hasComponent, refuseTaken, removeComponent, writeComponent, type ComponentKind } from './own-components'
import type { Extensions } from './service'

type Connectors = Pick<McpServerManager, 'getServers' | 'addServer' | 'updateServer' | 'removeServer' | 'toggleServer' | 'testServer'>

export interface OperationSources {
  extensions: Pick<Extensions, 'refreshed'>
  received: Pick<ReceivedFolders, 'take'>
  folder: () => string | null
  connectors: Connectors
  /** Starts anew what runs from plugins on this host. */
  restartPlugins: () => Promise<void>
  /** A server is set. */
  connected: () => boolean
  /** Sends everything to the server now. */
  sync: () => Promise<{ ok: boolean; error?: string }>
}

const CATEGORY: Partial<Record<ExtensionKind, HomeSyncCategory>> = { plugin: 'plugins', skill: 'skills', agent: 'agents', command: 'commands' }
const isComponent = (kind: string): kind is ComponentKind => kind === 'skill' || kind === 'agent' || kind === 'command'
/** All that says how a connector starts: what the new one does not name is gone. */
const BLANK = { url: undefined, headers: undefined, command: undefined, args: undefined, env: undefined, workingDirectory: undefined, oauth: undefined, description: undefined }

export class ExtensionOperations {
  private last: Promise<unknown> = Promise.resolve()

  constructor(private readonly sources: OperationSources) {}

  async install(source: ExtensionSource, { replace }: ExtensionInstallOptions = {}): Promise<ExtensionChange> {
    // An upload that nobody takes goes after two minutes, so it is taken before the wait for others.
    if ('folder' in source) return this.sources.received.take(source.folder, (folder) => this.next(() => this.putReceived(folder, replace === true)))
    return this.next(async () => {
      if ('marketplace' in source) {
        const installed = await installListed(source.name, source.marketplace, undefined, true)
        const change = await this.pluginChanged(installed.key)
        await toldInstalled(installed)
        return change
      }
      if ('connector' in source) return this.done('connector', `connector/${await this.putConnector(source.connector, replace === true)}`)
      const [kind, text] = Object.entries(source)[0] ?? []
      if (!kind || !isComponent(kind)) throw new Error('Name a plugin of a marketplace, a folder, a connector, a skill, an agent or a command to install.')
      return this.done(kind, `${kind}/${await writeComponent(kind, text, replace === true)}`)
    })
  }

  update(id: string): Promise<ExtensionChange> {
    return this.next(async () => {
      const plugin = pluginOf(id)
      if (!plugin) throw new Error('Only a plugin has a place to take an update from. Install the new version in its place.')
      await updatePlugin(plugin)
      return this.pluginChanged(plugin)
    })
  }

  enable(id: string): Promise<ExtensionChange> {
    return this.turn(id, true)
  }

  disable(id: string): Promise<ExtensionChange> {
    return this.turn(id, false)
  }

  remove(id: string): Promise<ExtensionChange> {
    return this.next(async () => {
      const plugin = pluginOf(id)
      if (plugin) {
        await uninstallPlugin(plugin)
        const change = await this.pluginChanged(plugin)
        await toldUninstalled(plugin)
        return change
      }
      const [kind, place] = ownPlace(id)
      if (isComponent(kind)) {
        removeComponent(kind, place)
        switchComponent(id, true)
      } else {
        const server = this.connector(id)
        if (server) this.sources.connectors.removeServer(server)
      }
      return this.done(kind, id)
    })
  }

  private turn(id: string, on: boolean): Promise<ExtensionChange> {
    return this.next(async () => {
      const plugin = pluginOf(id)
      if (plugin) {
        await switchPlugin(plugin, on)
        return this.pluginChanged(plugin)
      }
      // A connector has a switch of its own wherever it came from.
      if (/^(?:project\/|plugin\/[^/]+\/)?connector\//.test(id)) {
        const server = this.connector(id)
        if (!server) throw missing(id)
        await this.sources.connectors.toggleServer(server, on)
        return this.done('connector', id)
      }
      const [kind, place] = ownPlace(id)
      if (isComponent(kind)) {
        if (!hasComponent(kind, place)) throw missing(id)
        switchComponent(id, on)
      }
      return this.done(kind, id)
    })
  }

  /** The manager's id of the connector with this id in the list. */
  private connector(id: string): string | undefined {
    return connectorItems(this.sources.connectors.getServers(), this.sources.folder()).find(({ item }) => item.id === id)?.server
  }

  /** A plugin or a skill that a client sent as a folder. */
  private async putReceived(folder: string, replace: boolean): Promise<ExtensionChange> {
    const found = await recognize(folder)
    if (found.kind === 'skill') {
      await refuseOversized(found.root)
      return this.done('skill', `skill/${await adoptSkill(found.root, found.name, replace)}`)
    }
    const installed = await installFolder(found.root, replace ? undefined : (id) => refuseTaken(`plugin/${id}`))
    const change = await this.pluginChanged(installed.key)
    await toldInstalled(installed)
    return change
  }

  /** Saves the person's own connector and waits for its first start. */
  private async putConnector(given: Omit<ExternalMcpServerConfig, 'id' | 'enabled'>, replace: boolean): Promise<string> {
    const { connectors } = this.sources
    const name = typeof given.name === 'string' ? given.name.trim() : ''
    if (!name || !(given.type === 'stdio' ? given.command : given.url)) throw new Error('A connector needs a name and a command or an address.')
    const { name: _name, type, url, headers, command, args, env, workingDirectory, oauth, description } = given
    const config = { ...BLANK, name, type, url, headers, command, args, env, workingDirectory, oauth, description } as Omit<ExternalMcpServerConfig, 'id' | 'enabled'>
    const before = connectors.getServers().find((server) => server.name === name && isOwnConnector(server))
    if (before && !replace) refuseTaken(`connector/${name}`)
    const saved = before ? connectors.updateServer(before.id, config) : connectors.addServer({ ...config, enabled: true })
    if (!saved) throw new Error(`The connector ${name} was not saved.`)
    if (saved.enabled) await connectors.testServer(saved.id)
    return name
  }

  private async pluginChanged(plugin: string): Promise<ExtensionChange> {
    const server = await this.deliver('plugin')
    await this.sources.restartPlugins()
    return this.answer(`plugin/${plugin}`, server)
  }

  private async done(kind: ExtensionKind, id: string): Promise<ExtensionChange> {
    return this.answer(id, await this.deliver(kind))
  }

  private async answer(id: string, server: ExtensionDelivery): Promise<ExtensionChange> {
    const { items, version } = await this.sources.extensions.refreshed()
    return { item: items.find((item) => item.id === id) ?? null, server, version }
  }

  private async deliver(kind: ExtensionKind): Promise<ExtensionDelivery> {
    extensionsTouched()
    const category = CATEGORY[kind]
    if (!category) return { state: 'not-needed' }
    if (!this.sources.connected()) return { state: 'off', reason: 'No Bridge server is set.' }
    const { enabled, off } = homeSyncSettings()
    if (!enabled || off.includes(category)) return { state: 'off', reason: `Synced data leaves out ${enabled ? category : 'everything'}.` }
    const { ok, error } = await this.sources.sync()
    return ok ? { state: 'accepted' } : { state: 'failed', reason: error ?? 'The server did not take it.' }
  }

  /** After the change before, whether that one worked or not. */
  private next<T>(run: () => Promise<T>): Promise<T> {
    const result = this.last.then(run)
    this.last = result.catch(() => {})
    return result
  }
}

const missing = (id: string) => new Error(`There is no extension ${id}.`)

/** `plugin/<name>@<marketplace>` itself, not what it brought. */
const pluginOf = (id: string): string | undefined => /^plugin\/([^/]+)$/.exec(id)?.[1]

/** The kind and the place of something of the person's own. */
function ownPlace(id: string): [ExtensionKind, string] {
  const [, kind, place] = /^(skill|agent|command|connector)\/(.+)$/.exec(id) ?? []
  if (kind && place) return [kind as ExtensionKind, place]
  if (id.startsWith('plugin/')) throw new Error('It is a part of a plugin. Remove or turn off the plugin.')
  if (id.startsWith('project/')) throw new Error('It is one of the files of the project. Change it there.')
  throw missing(id)
}
