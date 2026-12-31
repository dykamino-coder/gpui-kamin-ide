// The installation a command was reviewed for, independently of its wording.
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { installedPluginRows, installFor, type InstalledRow } from '../plugins/installed'

export interface HookScope { revision: string; installation: string }

export async function hookScope(row: InstalledRow): Promise<HookScope> {
  const folder = row.installPath!
  const root = await fs.realpath(folder)
  const stat = await fs.stat(root, { bigint: true })
  // A re-install may reuse both the name and the version. Registry revisions
  // cover in-place updates, file identity also distinguishes a replaced tree.
  const revision = createHash('sha256').update(JSON.stringify([
    folder, root, stat.dev.toString(), stat.ino.toString(), stat.birthtimeNs.toString(),
    row.projectPath, row.scope, row.version, row.sourceRevision, row.installedAt, row.lastUpdated,
  ])).digest('hex')
  const who = row.projectPath ? `Project ${row.projectPath}` : row.scope === 'managed' ? 'Managed' : 'User'
  const version = row.version ? ` · ${row.version}` : ''
  return { revision, installation: `${who}${version} · ${root}` }
}

export function hookCopies(id: string, folder: string): InstalledRow[] {
  const rows = installedPluginRows()[id] ?? []
  if (!rows.length) return [{ installPath: folder }]
  const copies = new Set(rows.map(row => installFor(rows, row.projectPath)))
  return [...copies].filter((row): row is InstalledRow => !!row)
}

/** Select the same row as enabled.ts even when two records share a folder. */
export async function selectedScope(id: string, folder: string, cwd?: string): Promise<HookScope | undefined> {
  const row = installFor(hookCopies(id, folder), cwd)
  if (row?.installPath === folder) return hookScope(row)
}
