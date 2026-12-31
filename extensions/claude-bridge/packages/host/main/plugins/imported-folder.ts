import fs from 'node:fs'
import path from 'node:path'
import { pluginManifestObjectAsync } from './manifest-file'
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

export function catalogFolder(entry: any): string | undefined {
  const src = entry.source
  if (src === undefined) return entry.name
  if (typeof src === 'string') return src
  if (src?.source === 'directory' || src?.source === 'local') return src.path
}

/** Only a directory declaration in the saved catalogue may name a separate
 * local plugin. Never interpret it as a repository path or use the page's path. */
async function declaredDirectory(folder: string, name: string) {
  const dir = path.resolve(folder)
  if (dir === path.parse(dir).root || !await trustedFolder(dir, dir) || (await pluginManifestObjectAsync(dir))?.name !== name) {
    throw new Error('Check the directory in the marketplace. It must contain a readable plugin with the listed name.')
  }
  return { relative: '.', local: dir, folders: undefined }
}

export async function importedFolder(entry: any, origin: string) {
  const src = entry.source
  const folder = catalogFolder(entry)
  if (typeof folder !== 'string' || !folder) return null
  if (path.isAbsolute(folder)) return src?.source === 'directory' ? declaredDirectory(folder, entry.name) : null
  if (folder.includes(':')) return null
  const parts = folder.replaceAll('\\', '/').split('/').filter(part => part && part !== '.')
  if (parts.includes('..') || parts[0] === '.git') return null
  let relative = parts.join('/') || '.'
  let dir = path.join(origin, relative)
  // A full checkout tries the named child first. Only a missing child allows
  // the root: never replace a linked or unreadable child with a different tree.
  if (src === undefined && await trustedFolder(origin, origin)) {
    const absent = await fs.promises.lstat(dir).then(() => false, error => error.code === 'ENOENT')
    if (absent) {
      if (!sharedSkills(entry) && (await pluginManifestObjectAsync(origin))?.name !== entry.name) {
        return { relative, local: null, folders: undefined, error: 'The marketplace has no folder or root plugin with the listed name.' }
      }
      relative = '.'
      dir = origin
    }
  }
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
