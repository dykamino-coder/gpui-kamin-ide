// The list of marketplaces made again from their checkouts, when the list itself
// is cut or empty. A marketplace that is a folder of the person's leaves no
// trace there: it is named when an installed plugin comes from it.
import fs from 'node:fs'
import path from 'node:path'
import { bridgeHome } from '../bridge-home'
import { installedPluginRows } from '../plugins/installed'
import { splitPluginId } from '../plugins/plugin-id'
import type { Restored } from '../settings-file'
import { assertValidName } from '../validators'
import type { MarketplaceEntry, MarketplaceSource } from './known-store'

/** The address `origin` has in a checkout's own settings. */
function originOf(checkout: string): string | undefined {
  const config = fs.readFileSync(path.join(checkout, '.git', 'config'), 'utf8')
  const origin = config.split(/^\s*(?=\[)/m).find(section => /^\[remote "origin"\]/i.test(section))
  return /^\s*url\s*=\s*"?([^"\r\n]*?)"?\s*$/im.exec(origin ?? '')?.[1]
}

function sourceOf(url: string): MarketplaceSource {
  const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url)?.[1]
  return repo ? { source: 'github', repo } : { source: 'git', url }
}

/** What the checkouts in `folder` tell. Only reads. */
export function marketplacesIn(folder: string): Record<string, MarketplaceEntry> {
  const found: Array<[string, MarketplaceEntry]> = []
  for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
    const installLocation = path.join(folder, name)
    try {
      assertValidName(name, 'marketplace name')
      if (name.startsWith('.')) continue // a download that did not end
      const url = originOf(installLocation)
      if (url) found.push([name, { source: sourceOf(url), installLocation, lastUpdated: fs.statSync(path.join(installLocation, '.git')).mtime.toISOString() }])
    } catch { /* no checkout */ }
  }
  return Object.fromEntries(found)
}

/** The marketplaces plugins are installed from that are not among `found`. */
export function lostMarketplaces(pluginIds: string[], found: Record<string, unknown>): string[] {
  const used = new Set(pluginIds.map(id => splitPluginId(id).marketplace))
  return [...used].filter(name => name && name !== 'local' && !Object.hasOwn(found, name))
}

/** Bridge's own list again, with what the person has to do where it is not whole. */
export function restoredMarketplaces(): Restored {
  const value = marketplacesIn(bridgeHome().marketplaces)
  const lost = lostMarketplaces(Object.keys(installedPluginRows()), value)
  return {
    value: Object.keys(value).length ? value : undefined,
    text: lost.length ? `Plugins you installed come from marketplaces that were not found: ${lost.join(', ')}. Add them again to update these plugins.` : undefined,
  }
}
