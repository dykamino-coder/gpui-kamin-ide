import fs from 'node:fs'
import path from 'node:path'
import { relativeWithin } from '../utils/within-root'
import { changeOwn } from '../own-files'
import { assertCopy, field, objectOf, put, type Context, type Found } from './found'
import type { PluginFiles } from './plugins'
import { bridgeHome } from '../bridge-home'
import { knownMarketplaces, type MarketplaceEntry } from '../marketplace/known-store'
import { copyCatalog } from '../marketplace/catalog-copy'
import { refuseReservedName } from '../marketplace/marketplace-name'
import { displaySource } from '../marketplace/url-auth'
import { assertValidName } from '../validators'
import { isRecord } from '@kamin/bridge-contracts/is-record'

export function findMarketplaces({ mark }: Context, { root, marketplaces: theirs }: PluginFiles): Found[] {
  return Object.entries(theirs).flatMap(([name, entry]): Found[] => {
    if (!isRecord(entry) || !isRecord(entry.source)) return []
    const shown = displaySource(entry.source)
    const own = objectOf(field(knownMarketplaces(), name))
    return [{
      kind: 'marketplace', id: name, name, description: String(shown.repo ?? shown.url ?? shown.path ?? ''),
      proof: mark([entry, own]), theirs: mark(entry.source), ours: own.source === undefined ? undefined : mark(own.source),
      async take(report) {
        assertValidName(name, 'marketplace name')
        // What Bridge has under this name from before stays usable.
        if (own.source === undefined) refuseReservedName(name)
        const from = String(entry.installLocation ?? '')
        const copied = !!relativeWithin(root, from)
        const to = path.join(bridgeHome().marketplaces, name)
        // An earlier full checkout may be the only offline copy of its plugins.
        if ((copied || own.installLocation === to) && fs.existsSync(to) && (!own.catalogOrigin || own.installLocation !== to)) {
          throw new Error('This marketplace already has a local copy. Remove it before replacing it.')
        }
        const saved = { ...entry, installLocation: copied ? to : from } as MarketplaceEntry
        if (copied) {
          saved.catalogOrigin = from
          // Do not fetch a missing checkout at startup for a snapshot.
          saved.autoUpdate ??= false
        } else delete saved.catalogOrigin
        const publish = () => changeOwn('knownMarketplaces', known => {
          assertCopy(mark, own, objectOf(field(known, name)))
          put(known, name, saved)
        })
        if (copied) await copyCatalog(from, to, { report, publish })
        else await publish()
        return mark(entry.source)
      },
    }]
  })
}
