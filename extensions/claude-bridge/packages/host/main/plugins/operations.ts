// What a person or a program does with a plugin. The page's channels and the
// extensions API both end here; the caller reloads what runs from plugins.
import { refreshMarketplaceOnce } from '../marketplace/refresh'
import { requestHookApproval } from '../sync/hook-approvals'
import { forgetApprovals } from '../sync/plugin-hooks'
import { declaredFiles, filesToInstall } from './declared-files'
import { assertCanEnablePlugins, enabledDependants, resolveDependencyClosure } from './dependencies'
import { installedPluginRows } from './installed'
import { splitPluginId } from './plugin-id'
import { publishPlugin, type PluginCheck, type PluginInstall, type PluginPublication } from './publish'
import { changePlugins, type PluginRegistry } from './registry'

async function requestDependencyHookApprovals(data: PluginRegistry, dependencyIds: readonly string[]): Promise<void> {
  for (const dependencyId of dependencyIds) {
    const root = data?.plugins?.[dependencyId]?.[0]?.installPath
    if (typeof root === 'string') {
      try { await requestHookApproval(dependencyId, root, data.catalog) } catch { /* approval remains discoverable from the modal scan */ }
    }
  }
}

export async function reviewPublication(result: PluginPublication): Promise<void> {
  const { data, dependencies, cacheDir, key } = result
  try { await requestHookApproval(key, cacheDir, data.catalog) } catch { /* retried by the pending approval scan */ }
  await requestDependencyHookApprovals(data, dependencies)
}

export async function installPluginCache(input: Omit<PluginInstall, 'update'>) {
  const result = await publishPlugin(input)
  if (!result) throw new Error('Plugin installation did not publish a cache')
  await reviewPublication(result)
  return result
}

async function tellHooks(event: 'PluginInstalled' | 'PluginUninstalled', data: Record<string, unknown>): Promise<void> {
  try {
    const { emitBridgeHookEvent } = await import('../hooks/emit-bridge-event')
    emitBridgeHookEvent(event, data)
  } catch { /* the person's hooks do not decide about the plugin */ }
}

/** `shownPath`: the folder a page showed; none: the one the marketplace declares. */
export async function installListed(name: string, marketplace: string, shownPath?: string, preserveEnabled = false, { check, catalog }: Pick<PluginInstall, 'check' | 'catalog'> = {}) {
  const files = shownPath === undefined ? await declaredFiles(name, marketplace, { catalog }) : await filesToInstall(name, marketplace, shownPath)
  return installPluginCache({ name, marketplace, preserveEnabled, check, catalog, ...files })
}
/** A plugin of no marketplace. */
export const installFolder = (input: Omit<PluginInstall, 'marketplace' | 'update'>) =>
  installPluginCache({ marketplace: 'local', preserveEnabled: true, ...input })
export const toldInstalled = ({ key, version, cacheDir }: Pick<PluginPublication, 'key' | 'version' | 'cacheDir'>) =>
  tellHooks('PluginInstalled', { pluginId: key, version, installPath: cacheDir })

/** Where a plugin takes its updates from. */
export function listedPlugin(id: string): { name: string; marketplace: string } {
  const { name, marketplace } = splitPluginId(id)
  if (marketplace === 'local') throw new Error(`${name} came from a folder. Install that folder again to update it.`)
  return { name, marketplace }
}

/** Takes what the marketplace offers now; false: the plugin has it. A marketplace is
 *  one checkout, so its other installed plugins are updated with it. */
export async function updatePlugin(id: string): Promise<boolean> {
  const { name, marketplace } = listedPlugin(id)
  const place = () => installedPluginRows()[id]?.[0]?.installPath
  const before = place()
  const market = await refreshMarketplaceOnce(marketplace, reviewPublication)
  // With a time of the update only the source of some plugin failed; if it is this one, the install below says so.
  if (!market.ok && !market.lastUpdated) throw new Error(market.error ?? `The marketplace ${marketplace} was not updated.`)
  const published = await publishPlugin({ name, marketplace, preserveEnabled: true, unlessSame: true, ...await declaredFiles(name, marketplace) })
  if (published) await reviewPublication(published)
  // A repaired copy returns to the folder it had: its name is made of its contents.
  return !!published || place() !== before
}

export async function uninstallPlugin(id: string, check?: PluginCheck): Promise<void> {
  const { name, marketplace } = splitPluginId(id)
  await changePlugins(async data => {
    const dependants = enabledDependants(data, id)
    if (dependants.length) throw new Error('Cannot uninstall ' + id + '; required by enabled plugin(s): ' + dependants.join(', '))
    if (data.plugins[id]) await check?.({ data, key: id, dependencies: [] })
    await data.uninstall(name, marketplace)
  })
  await forgetApprovals([id])
}
export const toldUninstalled = (id: string) => tellHooks('PluginUninstalled', { pluginId: id })

/** Turns a plugin on, with those it needs, or off. */
export async function switchPlugin(id: string, enabled: boolean, check?: PluginCheck): Promise<void> {
  const { data, dependencies } = await changePlugins(async data => {
    if (!data.plugins[id]) throw new Error('Plugin ' + id + ' is not installed')
    const dependencies = enabled ? resolveDependencyClosure(data, id) : []
    if (enabled) await assertCanEnablePlugins(data, [...dependencies, id])
    else {
      const dependants = enabledDependants(data, id)
      if (dependants.length) throw new Error('Required by enabled plugin(s): ' + dependants.join(', '))
    }
    await check?.({ data, key: id, dependencies })
    await data.commit({ dependencies, key: id, enabled })
    return { data, dependencies }
  })
  if (!enabled) return
  await requestDependencyHookApprovals(data, dependencies)
  const root = data.plugins[id]?.[0]?.installPath
  if (typeof root === 'string') await requestHookApproval(id, root, data.catalog)
}
