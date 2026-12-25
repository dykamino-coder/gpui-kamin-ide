import type { ExtensionSource } from '@kamin/bridge-contracts/extension-source'
import { displaySource } from './url-auth'
import { knownMarketplaces } from './known-store'

export interface MarketplaceListItem {
  name: string
  from: ExtensionSource
  source: Record<string, unknown>
  installLocation: string
  lastUpdated: string
  autoUpdate: boolean
  isAnthropicOfficial: boolean
}

export function listMarketplaces(): MarketplaceListItem[] {
  return Object.entries(knownMarketplaces()).map(([name, info]) => ({
    name,
    from: info.from,
    source: displaySource(info.source || {}),
    installLocation: info.installLocation || '',
    lastUpdated: info.lastUpdated || '',
    // Mirror known_marketplaces.json semantics: missing ⇒ true (auto-update on).
    autoUpdate: info.autoUpdate !== false,
    isAnthropicOfficial: name.includes('anthropic') || name === 'claude-plugins-official',
  }))
}
