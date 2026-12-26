// The name of a new marketplace. It is a part of the id of each of its plugins,
// so without another wish it is the one the marketplace gives itself, as in Claude Code.
import fs from 'node:fs'
import path from 'node:path'
import { bridgeHome } from '../bridge-home'
import { requireMarketplace } from '../plugins/marketplace-file'
import { assertValidName } from '../validators'
import { knownMarketplaces } from './known-store'

/** With this code the person is asked for another name. */
const ask = (code: 'MARKETPLACE_EXISTS' | 'MARKETPLACE_NAME', text: string): never => {
  throw Object.assign(new Error(`${text} Give this one another name.`), { code })
}

export function refuseReservedName(name: string): void {
  if (name === 'local') ask('MARKETPLACE_NAME', 'The name "local" stands for plugins of no marketplace.')
}

export function refuseMarketplaceName(name: string): void {
  refuseReservedName(name)
  if (Object.hasOwn(knownMarketplaces(), name)) ask('MARKETPLACE_EXISTS', `There is already a marketplace "${name}".`)
}

/** Where a downloaded one is kept. */
export function newMarketplaceFolder(name: string): string {
  const folder = path.join(bridgeHome().marketplaces, name)
  if (fs.lstatSync(folder, { throwIfNoEntry: false })) ask('MARKETPLACE_EXISTS', `A folder for a marketplace "${name}" already exists.`)
  return folder
}

/** The name in the files; `address`: what to call one that has none. */
export function ownMarketplaceName(files: string, address: string): string {
  const given = requireMarketplace(files).name
  const name = typeof given === 'string' && given.trim() ? given.trim() : folderName(address)
  try {
    assertValidName(name, 'marketplace name')
  } catch {
    ask('MARKETPLACE_NAME', `The marketplace calls itself "${name}", which cannot be a part of an id.`)
  }
  refuseMarketplaceName(name)
  return name
}

const folderName = (address: string): string =>
  address.replace(/[/\\]+$/, '').replace(/\.git$/, '').split(/[/\\:@]/).pop()!.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64) || 'marketplace'
