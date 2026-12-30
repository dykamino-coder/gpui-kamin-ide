import fs from 'node:fs'
import path from 'node:path'
import { copyTree } from './plugin-files'
import { trustedFolder } from '../catalog-icons/local'
import type { MarketplaceEntry } from '../marketplace/known-store'

/** The folder the catalogue would have supplied in a full checkout. A
 * separately declared Git plugin continues to use its own URL and pin. */
export function fromCatalog(entry: any, market?: MarketplaceEntry): market is MarketplaceEntry & { catalogOrigin: string } {
  const src = entry.source
  return typeof market?.catalogOrigin === 'string' && path.isAbsolute(market.catalogOrigin) && (src === undefined || typeof src === 'string' ||
    src?.source === 'local' || src?.source === 'directory')
}

export async function importedFolder(entry: any, origin: string) {
  const src = entry.source
  const folder = src === undefined ? entry.name : typeof src === 'string' ? src : src?.path
  if (typeof folder !== 'string' || !folder || path.isAbsolute(folder) || folder.includes(':')) return null
  const parts = folder.replaceAll('\\', '/').split('/').filter(part => part && part !== '.')
  if (parts.includes('..') || parts[0] === '.git') return null
  const relative = parts.join('/') || '.'
  const dir = path.join(origin, relative)
  const folders = relative === '.' ? sharedSkills(entry) : undefined
  const local = await trustedFolder(origin, dir) && (await fs.promises.stat(dir)).isDirectory()
    && (!folders || (await Promise.all(folders.map(folder => trustedFolder(dir, path.join(dir, folder))))).every(Boolean))
  return { relative, local: local ? dir : null, folders }
}

/** Several plugins can share "./", each declaring just its own skill folders.
 * Keep their layout so that the original catalogue paths still resolve. */
function sharedSkills(entry: any): string[] | undefined {
  if (!entry.skills || ['commands', 'agents', 'hooks', 'mcpServers', 'lspServers'].some(key => entry[key])) return
  const refs = Array.isArray(entry.skills) ? entry.skills : [entry.skills]
  const folders = new Set<string>()
  for (const ref of refs) {
    const folder = typeof ref === 'string' ? ref.replace(/^\.\//, '').replace(/\/$/, '') : ''
    if (!folder || folder.split('/').some(part => !/^[a-zA-Z0-9_-][a-zA-Z0-9_. -]*$/.test(part))) {
      throw new Error('This plugin lists an invalid skill folder.')
    }
    folders.add(folder)
  }
  if (!folders.size) throw new Error('This plugin lists no skill folders.')
  return [...folders].filter(child => ![...folders].some(parent => child.startsWith(parent + '/')))
}

export async function stageFolders(root: string, stage: string, folders: string[]) {
  for (const folder of folders) {
    const dir = path.join(root, folder)
    if (!await trustedFolder(root, dir)) throw new Error('A skill folder of this plugin is unavailable.')
    const target = path.join(stage, folder)
    await fs.promises.mkdir(target, { recursive: true })
    await copyTree(dir, target)
  }
}
