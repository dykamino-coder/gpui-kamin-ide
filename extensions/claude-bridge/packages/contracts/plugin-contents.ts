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
}

export interface PluginContentItem { name: string; description?: string }
/** What a plugin directory provides (`plugins:get-contents`). */
export interface PluginContents {
  skills: PluginContentItem[]
  agents: PluginContentItem[]
  commands: PluginContentItem[]
  mcpServers: string[]
  hooks: { event: string; matcher?: string; type: string; summary: string }[]
}
