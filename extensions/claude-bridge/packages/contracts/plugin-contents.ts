import type { GitPlace } from './extension-item.js'

export interface PluginContentCounts {
  commands: number
  agents: number
  skills: number
  lspServers: number
  mcpServers: number
  hooks: number
  isBrokenMarketplace?: boolean
  subPluginTotal?: number
  subPluginInstalled?: number
  nestedMarketplaceName?: string
  nestedMarketplaceRegistered?: boolean
}

/** An installed plugin with what it holds and needs, as a person reads it (`plugins:list-installed`). */
export interface InstalledPluginInfo {
  hasOptions?: boolean
  iconKey?: string
  name: string
  marketplace: string
  /** Of its marketplace (MarketplaceInfo.address); empty when it is not known. */
  marketplaceAddress: string
  /** Not switched off by the person. */
  enabled: boolean
  version: string
  scope: string
  installPath: string
  installedAt: string
  description: string
  /** Its files are on this computer. */
  isCached: boolean
  counts: PluginContentCounts
  /** A plugin of no marketplace that was downloaded. */
  repository?: GitPlace & { commit: string }
  dependencies: Array<{ name: string; requested: string; installed: boolean; enabled: boolean; issue?: string }>
}

export interface PluginContentItem { iconKey?: string; name: string; description?: string }
/** What a plugin directory provides (`plugins:get-contents`). */
export interface PluginContents {
  iconKey?: string
  serverIcons?: (string | null | undefined)[]
  skills: PluginContentItem[]
  agents: PluginContentItem[]
  commands: PluginContentItem[]
  mcpServers: string[]
  hooks: { event: string; matcher?: string; type: string; summary: string }[]
}
