// The commands, agents or output styles a plugin's manifest names itself.
import fs from 'node:fs'
import path from 'node:path'
import { readCatalogText } from '../ipc/catalog-read'
import { presentOr } from './folders'

export interface DeclaredEntry {
  name: string
  meta: Record<string, unknown>
  /** Its file in the plugin; null when the manifest holds the text itself. */
  source: string | null
}

/** The place a manifest names, or null when it lies outside the plugin. */
export function insidePlugin(pluginRoot: string, ref: string): string | null {
  const resolved = path.resolve(pluginRoot, ref)
  const relative = path.relative(path.resolve(pluginRoot), resolved)
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ? null : resolved
}

/** The existing paths a manifest names, each a folder or a file. */
export async function declaredPaths(pluginRoot: string, refs: unknown[]): Promise<{ path: string; folder: boolean }[]> {
  const found: { path: string; folder: boolean }[] = []
  for (const ref of refs) {
    const resolved = typeof ref === 'string' ? insidePlugin(pluginRoot, ref) : null
    const stat = resolved && (await presentOr(fs.promises.stat(resolved), null))
    if (resolved && stat) found.push({ path: resolved, folder: stat.isDirectory() })
  }
  return found
}

/** A manifest field as a list: one path, one map of entries, or several of both. */
export const declarations = (field: unknown): unknown[] => (Array.isArray(field) ? field : field ? [field] : [])

/** The entries a manifest names with their data. */
export function declaredEntries(pluginRoot: string, items: unknown[]): DeclaredEntry[] {
  const entries: DeclaredEntry[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    for (const [name, meta] of Object.entries(item)) {
      if (!meta || typeof meta !== 'object') continue
      const { source: ref } = meta as { source?: unknown }
      const source = typeof ref === 'string' ? insidePlugin(pluginRoot, ref) : null
      if (typeof ref === 'string' && !source) continue
      entries.push({ name, meta, source })
    }
  }
  return entries
}

export async function entryText({ source, meta }: DeclaredEntry): Promise<string | null> {
  if (source) return readCatalogText(source)
  return typeof meta.content === 'string' ? meta.content : null
}

/** What the manifest says of an entry itself: it wins over the entry's file. */
export function stated<K extends string>(meta: Record<string, unknown>, fields: Record<K, string>): { [P in K]?: string } {
  const out: { [P in K]?: string } = {}
  for (const key in fields) {
    const value = meta[fields[key]]
    if (typeof value === 'string') out[key] = value
  }
  return out
}

/** The row without the fields that have no value: they do not cross to a page. */
export function present<T extends object>(row: T): T {
  for (const key in row) if (row[key] === undefined) delete row[key]
  return row
}
