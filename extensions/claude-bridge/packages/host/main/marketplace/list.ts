import { displaySource, marketplaceAddress } from './url-auth'
import { knownMarketplaces } from './known-store'

export interface MarketplaceListItem {
  name: string
  source: Record<string, unknown>
  address: string
  installLocation: string
  lastUpdated: string
  autoUpdate: boolean
  isAnthropicOfficial: boolean
}

export function listMarketplaces(): MarketplaceListItem[] {
  return Object.entries(knownMarketplaces()).map(([name, info]) => ({
    name,
    source: displaySource(info.source || {}),
    address: marketplaceAddress(info.source),
    installLocation: info.installLocation || '',
    lastUpdated: info.lastUpdated || '',
    // Mirror known_marketplaces.json semantics: missing ⇒ true (auto-update on).
    autoUpdate: info.autoUpdate !== false,
    isAnthropicOfficial: name.includes('anthropic') || name === 'claude-plugins-official',
  }))
}
