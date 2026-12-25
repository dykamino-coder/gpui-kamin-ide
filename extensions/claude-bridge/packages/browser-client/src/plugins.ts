// Skills, agents, plugins and their marketplaces.
import type { ChannelPort } from './connection'
import type { Dispose } from './transport'
import type { Agent, BrowseProgress, CreatedSkill, InstalledPlugin, Marketplace, MarketplacePlugin, MarketplaceRefresh, MarketplaceUpdate, PendingPluginHookApproval, PluginContents, PluginOptions, RestartResult, Skill } from './types'

export interface SkillsApi {
  list(): Promise<Skill[]>
  /** Creates a project skill (user skill when the workspace has no project settings). */
  create(name: string, content: string): Promise<CreatedSkill>
  read(path: string): Promise<string | null>
  /** Project and user skills only. */
  remove(path: string): Promise<void>
  /** A skill, command or agent of Claude Code, by its `path`. */
  setEnabled(path: string, enabled: boolean): Promise<void>
  copy(path: string): Promise<void>
}

export interface AgentsApi {
  list(): Promise<Agent[]>
}

export interface PluginsApi {
  installed(): Promise<InstalledPlugin[]>
  contents(pluginDir: string): Promise<PluginContents | null>
  install(name: string, marketplace: string, pluginPath: string): Promise<void>
  uninstall(name: string, marketplace: string): Promise<void>
  /** `pluginId` is `<name>@<marketplace>`. */
  setEnabled(pluginId: string, enabled: boolean): Promise<RestartResult>
  options(pluginId: string): Promise<PluginOptions>
  saveOptions(pluginId: string, values: Record<string, unknown>): Promise<RestartResult>
  marketplaces(): Promise<Marketplace[]>
  /** `source` is a git URL, `owner/repo`, or a directory inside the workspace container. */
  addMarketplace(name: string, source: string, auth?: { username?: string; token?: string }): Promise<Marketplace>
  removeMarketplace(name: string): Promise<void>
  updateMarketplace(name: string): Promise<MarketplaceUpdate>
  refreshMarketplaces(): Promise<{ ok: boolean; results: MarketplaceRefresh[] }>
  browse(marketplace: string): Promise<MarketplacePlugin[]>
  onMarketplaceUpdated(listener: (update: MarketplaceRefresh) => void): Dispose
  onBrowseProgress(listener: (progress: BrowseProgress) => void): Dispose
  onHooksAwaitingApproval(listener: (pending: PendingPluginHookApproval) => void): Dispose
}

export const skillsApi = (host: ChannelPort): SkillsApi => ({
  list: () => host.invoke<Skill[]>('skills:list'),
  create: (name, content) => host.invoke<CreatedSkill>('skills:create', name, content),
  read: (path) => host.invoke<string | null>('skills:read', path),
  remove: (path) => host.invoke<void>('skills:delete', path),
  setEnabled: (path, enabled) => host.invoke<void>('components:set-enabled', path, enabled),
  copy: (path) => host.invoke<void>('components:copy', path),
})

export const agentsApi = (host: ChannelPort): AgentsApi => ({
  list: () => host.invoke<Agent[]>('agents:list'),
})

export const pluginsApi = (host: ChannelPort): PluginsApi => ({
  installed: () => host.invoke<InstalledPlugin[]>('plugins:list-installed'),
  contents: (pluginDir) => host.invoke<PluginContents | null>('plugins:get-contents', pluginDir),
  install: (name, marketplace, pluginPath) => host.invoke<void>('plugins:install', name, marketplace, pluginPath),
  uninstall: (name, marketplace) => host.invoke<void>('plugins:uninstall', name, marketplace),
  setEnabled: (pluginId, enabled) => host.invoke<RestartResult>('plugins:set-enabled', pluginId, enabled),
  options: (pluginId) => host.invoke<PluginOptions>('plugins:get-options-schema', pluginId),
  saveOptions: (pluginId, values) => host.invoke<RestartResult>('plugins:save-options', pluginId, values),
  marketplaces: () => host.invoke<Marketplace[]>('plugins:list-marketplaces'),
  addMarketplace: (name, source, auth) =>
    host.invoke<Marketplace>('plugins:add-marketplace', name, source, ...(auth ? [auth] : [])),
  removeMarketplace: (name) => host.invoke<void>('plugins:remove-marketplace', name),
  updateMarketplace: (name) => host.invoke<MarketplaceUpdate>('plugins:update-marketplace', name),
  refreshMarketplaces: () =>
    host.invoke<{ ok: boolean; results: MarketplaceRefresh[] }>('plugins:refresh-all-marketplaces'),
  browse: (marketplace) => host.invoke<MarketplacePlugin[]>('plugins:browse-marketplace', marketplace),
  onMarketplaceUpdated: (listener) =>
    host.on('marketplaces:updated', (update) => listener(update as MarketplaceRefresh)),
  onBrowseProgress: (listener) => host.on('plugins:browse-progress', (progress) => listener(progress as BrowseProgress)),
  onHooksAwaitingApproval: (listener) =>
    host.on('plugin-hooks:awaiting-approval', (pending) => listener(pending as PendingPluginHookApproval)),
})
