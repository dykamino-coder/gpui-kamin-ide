// Changes to the extensions of this host. They run one after another, so two
// clients at once do not lose each other's entries, and each answers with how
// the extension is afterwards and whether the server took it. A change that an
// agent asks for goes the same way with `approve`: it is made ready, the person
// is shown what it is, and only then is it made. The others do not wait meanwhile.
import fs from 'node:fs'
import type { ExtensionChange, ExtensionDelivery, ExtensionInstallOptions, ExtensionKind, ExtensionSource } from '@kamin/bridge-contracts/extension-item'
import type { ExtensionAction } from '@kamin/bridge-contracts/extension-review'
import { switchComponent } from '../components/switched-off'
import { marketplaceAhead, pullMarketplace } from '../marketplace/refresh'
import { PluginCatalog } from '../plugins/catalog'
import { installedPluginRows } from '../plugins/installed'
import { installFolder, installListed, listedPlugin, switchPlugin, toldInstalled, toldUninstalled, uninstallPlugin, updatePlugin } from '../plugins/operations'
import { splitPluginId } from '../plugins/plugin-id'
import type { PluginCheck, PluginInstall } from '../plugins/publish'
import { connectorItems } from './connector-items'
import { isConnector, missing, ownPlace, pluginOf } from './extension-ids'
import { copyFromWorkspace } from './folder-copy'
import { recognize, refuseOversized } from './received-folder'
import { adoptSkill, hasComponent, refuseTaken, removeComponent, skillPlace, writeComponent, type ComponentKind } from './own-components'
import { download, repositoryOf, type Downloaded, type Repository } from './repository'
import { asShown, look, reviewItem, reviewSkill, type Approve } from './review'
import { saveConnector } from './save-connector'
import { deliver, type OperationSources } from './operation-sources'

type OnPercent = (percent: number) => void
type Change = Promise<ExtensionChange>
/** Of something that is there: a check when the person has to allow it. */
type PluginRun = (check?: PluginCheck) => Change

const isComponent = (kind: string): kind is ComponentKind => kind === 'skill' || kind === 'agent' || kind === 'command'
const rowOf = (plugin: string) => installedPluginRows()[plugin]?.[0]
const placeOf = ({ place: { git, ref, path } }: Repository, commit: string) =>
  `${git}${path ? `, folder ${path}` : ''}${ref ? `, ${ref}` : ''}, commit ${commit.slice(0, 12)}`

export class ExtensionOperations {
  private last: Promise<unknown> = Promise.resolve()

  constructor(private readonly sources: OperationSources) {}

  /** `onDownload`: how much of a repository has arrived. */
  async install(source: ExtensionSource, { replace }: ExtensionInstallOptions = {}, onDownload?: OnPercent, approve?: Approve): Change {
    if ('git' in source) {
      const repository = repositoryOf(source)
      return this.fetched(repository, onDownload, ({ folder, commit }) =>
        this.putReceived(folder, replace === true, placeOf(repository, commit), approve, { repository: repository.place, revision: commit }))
    }
    // An upload that nobody takes goes after two minutes, so it is taken before the wait for others.
    if ('folder' in source) return this.sources.received.take(source.folder, (folder) => this.putReceived(folder, replace === true, 'a folder', approve))
    if ('marketplace' in source) {
      return this.plugin('install', `the marketplace ${source.marketplace}`, async (check) => {
        const installed = await installListed(source.name, source.marketplace, undefined, true, { check })
        const change = await this.pluginChanged(installed.key)
        await toldInstalled(installed)
        return change
      }, approve)
    }
    return this.next(async () => {
      if ('connector' in source) return this.done('connector', `connector/${await saveConnector(this.sources.connectors, source.connector, replace === true)}`)
      const [kind, text] = Object.entries(source)[0] ?? []
      if (!kind || !isComponent(kind)) throw new Error('Name a plugin of a marketplace, a folder, a repository, a connector, a skill, an agent or a command to install.')
      return this.done(kind, `${kind}/${await writeComponent(kind, text, replace === true)}`)
    })
  }

  /** A plugin or a skill in a folder of a chat's working directory. */
  installFromWorkspace(folder: string, cwd: string, replace: boolean, approve: Approve): Change {
    return this.sources.received.lend(async (place) =>
      this.putReceived(await copyFromWorkspace(folder, cwd, place), replace, `the folder ${folder}`, approve))
  }

  async update(id: string, onDownload?: OnPercent, approve?: Approve): Change {
    const plugin = pluginOf(id)
    if (!plugin) throw new Error('Only a plugin has a place to take an update from. Install the new version in its place.')
    const { repository } = rowOf(plugin) ?? {}
    if (repository) return this.updateFromRepository(plugin, repositoryOf(repository), onDownload, approve)
    if (approve) return this.updateListed(plugin, approve)
    return this.next(async () => {
      await updatePlugin(plugin)
      return this.pluginChanged(plugin)
    })
  }

  enable(id: string, approve?: Approve): Change {
    return this.turn(id, true, approve)
  }

  disable(id: string, approve?: Approve): Change {
    return this.turn(id, false, approve)
  }

  async remove(id: string, approve?: Approve): Change {
    const plugin = pluginOf(id)
    if (plugin) {
      return this.plugin('remove', undefined, async (check) => {
        await uninstallPlugin(plugin, check)
        const change = await this.pluginChanged(plugin)
        await toldUninstalled(plugin)
        return change
      }, approve)
    }
    const [kind, place] = ownPlace(id)
    await this.allowed('remove', id, approve)
    return this.next(async () => {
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

  private async turn(id: string, on: boolean, approve?: Approve): Change {
    const action = on ? 'enable' : 'disable'
    const plugin = pluginOf(id)
    if (plugin) {
      return this.plugin(action, undefined, async (check) => {
        await switchPlugin(plugin, on, check)
        return this.pluginChanged(plugin)
      }, approve)
    }
    const [kind, place] = isConnector(id) ? (['connector', ''] as const) : ownPlace(id)
    await this.allowed(action, id, approve)
    return this.next(async () => {
      if (isComponent(kind)) {
        if (!hasComponent(kind, place)) throw missing(id)
        switchComponent(id, on)
      } else {
        const server = this.connector(id)
        if (!server) throw missing(id)
        await this.sources.connectors.toggleServer(server, on)
      }
      return this.done(kind, id)
    })
  }

  /** The manager's id of the connector with this id in the list. */
  private connector(id: string): string | undefined {
    return connectorItems(this.sources.connectors.getServers(), this.sources.folder()).find(({ item }) => item.id === id)?.server
  }

  /** Asks about something that is there and is no plugin. */
  private async allowed(action: ExtensionAction, id: string, approve: Approve | undefined): Promise<void> {
    if (!approve) return
    const item = (await this.sources.extensions.refreshed()).items.find((one) => one.id === id)
    if (!item) throw missing(id)
    const server = this.connector(id)
    await approve(reviewItem(action, item, this.sources.connectors.getServers().find((one) => one.id === server)))
  }

  /** A change of a plugin. `show`: what the person is shown it by, when that is not `run` itself. */
  private async plugin(action: ExtensionAction, source: string | undefined, run: PluginRun, approve?: Approve, show: (check: PluginCheck) => Promise<unknown> = run): Change {
    if (!approve) return this.next(() => run())
    const shown = await this.next(() => look(action, source, show))
    // It went to its end without a change of a plugin.
    if (!shown) return this.next(() => run())
    if (shown.same) return this.answer(shown.review.id, { state: 'not-needed' })
    await approve(shown.review)
    return this.next(() => run(asShown(shown)))
  }

  /** The download does not hold up the changes of others. */
  private fetched(repository: Repository, onDownload: OnPercent | undefined, use: (downloaded: Downloaded) => Change): Change {
    return this.sources.received.lend(async (place) => use(await download(repository, place, onDownload)))
  }

  private updateFromRepository(plugin: string, repository: Repository, onDownload?: OnPercent, approve?: Approve): Change {
    return this.fetched(repository, onDownload, async ({ folder, commit }) => {
      const id = `plugin/${plugin}`
      const row = rowOf(plugin)
      if (!row) throw missing(id)
      if (row.sourceRevision === commit && row.installPath && fs.existsSync(row.installPath)) {
        return approve ? this.answer(id, { state: 'not-needed' }) : this.next(() => this.done('plugin', id))
      }
      const found = await recognize(folder)
      if (found.kind !== 'plugin') throw new Error('The repository holds no plugin any more.')
      return this.plugin('update', placeOf(repository, commit), async (check) => {
        if (!rowOf(plugin)) throw missing(id)
        // Under the name it has, also when the new manifest gives another one.
        await installFolder({ source: found.root, name: splitPluginId(plugin).name, repository: repository.place, revision: commit, check })
        return this.pluginChanged(plugin)
      }, approve)
    })
  }

  /** The person is shown the newest version before the marketplace on this host is brought to it. */
  private updateListed(plugin: string, approve: Approve): Change {
    const { name, marketplace } = listedPlugin(plugin)
    if (!rowOf(plugin)) throw missing(`plugin/${plugin}`)
    return this.sources.received.lend(async (place) => {
      const ahead = await marketplaceAhead(marketplace, place)
      const catalog = ahead ? new PluginCatalog({ [marketplace]: ahead }) : undefined
      return this.plugin('update', `the marketplace ${marketplace}`, async (check) => {
        if (ahead) await pullMarketplace(marketplace)
        await installListed(name, marketplace, undefined, true, { check })
        return this.pluginChanged(plugin)
      }, approve, (check) => installListed(name, marketplace, undefined, true, { check, catalog }))
    })
  }

  /** A plugin or a skill as a folder that came from a client, a repository or a chat's working directory. */
  private async putReceived(
    folder: string, replace: boolean, source: string, approve?: Approve, from: Pick<PluginInstall, 'repository' | 'revision'> = {},
  ): Change {
    const found = await recognize(folder)
    if (found.kind === 'skill') {
      await refuseOversized(found.root)
      if (approve) {
        const place = skillPlace(found.name, found.root)
        const taken = hasComponent('skill', place)
        if (taken && !replace) refuseTaken(`skill/${place}`)
        await approve(await reviewSkill(found.root, found.name, `skill/${place}`, source, taken))
      }
      return this.next(async () => this.done('skill', `skill/${await adoptSkill(found.root, found.name, replace)}`))
    }
    const refuse = replace ? undefined : (id: string) => refuseTaken(`plugin/${id}`)
    return this.plugin('install', source, async (check) => {
      const installed = await installFolder({ source: found.root, refuse, check, ...from })
      const change = await this.pluginChanged(installed.key)
      await toldInstalled(installed)
      return change
    }, approve)
  }

  private async pluginChanged(plugin: string): Promise<ExtensionChange> {
    const server = await deliver('plugin', this.sources)
    await this.sources.restartPlugins()
    return this.answer(`plugin/${plugin}`, server)
  }

  private async done(kind: ExtensionKind, id: string): Promise<ExtensionChange> {
    return this.answer(id, await deliver(kind, this.sources))
  }

  private async answer(id: string, server: ExtensionDelivery): Promise<ExtensionChange> {
    const { items, version } = await this.sources.extensions.refreshed()
    return { item: items.find((item) => item.id === id) ?? null, server, version }
  }

  /** After the change before, whether that one worked or not. */
  private next<T>(run: () => Promise<T>): Promise<T> {
    const result = this.last.then(run)
    this.last = result.catch(() => {})
    return result
  }
}
