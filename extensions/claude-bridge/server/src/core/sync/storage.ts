import { invalidateRules } from './rule-index'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { debugLog, warnLog } from '../logging'
import { getDataDir } from '../stats/database/lifecycle'

/** The sync snapshot belongs on the same persistent volume as other server data. */
export function resolveSyncBase(): string {
  const configured = process.env.BRIDGE_SYNC_BASE?.trim()
  return path.resolve(configured || path.join(getDataDir(), 'bridge-sync'))
}

export function resolveLegacySyncBase(): string {
  return path.resolve(os.homedir(), 'bridge-sync')
}

/**
 * Prepare the sync store and copy the legacy container-layer store on first boot.
 * An existing target always wins so a stale legacy volume can never overwrite it.
 */
export function prepareSyncStorage(target = resolveSyncBase(), legacy = resolveLegacySyncBase()): string {
  if (!fs.existsSync(target))
    try {
      if (target !== legacy && fs.existsSync(legacy)) {
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.cpSync(legacy, target, { recursive: true })
        debugLog('[sync] Migrated legacy sync storage', {
          from: legacy,
          to: target,
        })
      } else {
        fs.mkdirSync(target, { recursive: true })
      }
    } catch (err) {
      warnLog('[sync] Failed to migrate legacy sync storage', {
        from: legacy,
        to: target,
        error: err instanceof Error ? err.message : String(err),
      })
      fs.mkdirSync(target, { recursive: true })
    }

  migrateSnapshotBackups(target)
  return target
}

const TOKEN_HASH_RE = /^[a-f0-9]{16}$/

/** Publication uses a stable sibling so a fresh process can recover it.
 * Callers serialize configuration operations with the per-user snapshot lock.
 * The two publication renames are synchronous: no reader in this process can
 * enter between them. Recovery errors propagate instead of exposing empty data.
 */
function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

/** Validate each existing component, including the owner directory. A project
 * root is a physical directory, never an alias into another owner's snapshot. */
function validateDirectory(directory: string, base = resolveSyncBase()): void {
  if (!inside(base, directory)) throw new Error('Path outside sync sandbox')
  const canonicalBase = fs.existsSync(base) ? fs.realpathSync(base) : base
  let current = base
  for (const component of path.relative(base, directory).split(path.sep).filter(Boolean)) {
    current = path.join(current, component)
    let stat: fs.Stats
    try {
      stat = fs.lstatSync(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (!stat.isDirectory() || !inside(canonicalBase, fs.realpathSync(current)))
      throw new Error('Invalid sync snapshot directory')
  }
}

function recoverSnapshot(destination: string, legacy: string[] = [], base = resolveSyncBase()): string {
  validateDirectory(destination, base)
  const previous = `${destination}.previous`
  if (!fs.existsSync(destination)) {
    const backup = fs.existsSync(previous) ? previous : legacy.length === 1 ? legacy[0] : undefined
    if (backup) {
      validateDirectory(backup, base)
      fs.renameSync(backup, destination)
      invalidateRules(destination)
    } else if (legacy.length > 1) throw new Error(`Ambiguous configuration backups: ${destination}`)
  }
  if (fs.existsSync(destination))
    for (const backup of [previous, ...legacy]) {
      try {
        fs.rmSync(backup, { recursive: true, force: true })
      } catch (error) {
        warnLog('Configuration recovery cleanup deferred', { destination, error: String(error) })
      }
    }
  return destination
}

/** A replaced tree on its way out: no reader takes it for a backup. */
export const retiredSnapshot = (destination: string) => `${destination}.retired-${crypto.randomUUID()}`

/** What an upload stopped by the end of the server left beside the published
 * trees: an unfinished candidate, or a replaced tree not yet removed. */
function removeLeftovers(parent: string): void {
  for (const name of fs.readdirSync(parent))
    if (/^[a-f0-9]{16}\.(?:retired-|candidate-(?!.*\.previous$))/.test(name))
      void fs.promises
        .rm(path.join(parent, name), { recursive: true, force: true })
        .catch((error) => warnLog('Upload leftovers stay', { directory: name, error: String(error) }))
}

/** Discover old random backup names once at startup, never on an addressed
 * request. New transactions use the deterministic .previous sibling. */
function migrateSnapshotBackups(base: string): void {
  const recoverChildren = (parent: string) => {
    validateDirectory(parent, base)
    if (!fs.existsSync(parent)) return
    removeLeftovers(parent)
    const backups = new Map<string, string[]>()
    for (const name of fs.readdirSync(parent)) {
      const key = name.slice(0, 16)
      if (!TOKEN_HASH_RE.test(key)) continue
      if (name !== `${key}.previous` && !(name.startsWith(`${key}.candidate-`) && name.endsWith('.previous'))) continue
      const entries = backups.get(key) ?? []
      if (name !== `${key}.previous`) entries.push(path.join(parent, name))
      backups.set(key, entries)
    }
    for (const [key, entries] of backups) {
      const destination = path.join(parent, key)
      try {
        recoverSnapshot(destination, entries, base)
      } catch (error) {
        warnLog('Configuration backup migration deferred', { destination, error: String(error) })
      }
    }
  }
  recoverChildren(path.join(base, 'users'))
  const projects = path.join(base, 'projects')
  validateDirectory(projects, base)
  if (fs.existsSync(projects))
    for (const owner of fs.readdirSync(projects))
      if (TOKEN_HASH_RE.test(owner)) {
        try {
          recoverChildren(path.join(projects, owner))
        } catch (error) {
          warnLog('Configuration owner migration deferred', { owner, error: String(error) })
        }
      }
}

/** The only enumeration boundary for externally visible project snapshots. */
export function publishedProjects(hash: string): Array<{ directory: string; projectPath: string }> {
  if (!TOKEN_HASH_RE.test(hash)) throw new Error('Invalid tokenId')
  const root = path.join(resolveSyncBase(), 'projects', hash)
  validateDirectory(root)
  if (!fs.existsSync(root)) return []
  const keys = new Map<string, string[]>()
  for (const name of fs.readdirSync(root)) {
    const key = name.slice(0, 16)
    if (
      TOKEN_HASH_RE.test(key) &&
      (name === key ||
        name === `${key}.previous` ||
        (name.startsWith(`${key}.candidate-`) && name.endsWith('.previous')))
    ) {
      const backups = keys.get(key) ?? []
      if (name.startsWith(`${key}.candidate-`)) backups.push(path.join(root, name))
      keys.set(key, backups)
    }
  }
  return [...keys]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([key, backups]) => {
      try {
        const directory = recoverSnapshot(path.join(root, key), backups)
        if (!fs.existsSync(directory)) return []
        const marker = path.join(directory, '_projectPath.txt')
        return [{ directory, projectPath: fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : key }]
      } catch (error) {
        warnLog('Cannot read project snapshot', { directory: path.join(root, key), error: String(error) })
        return []
      }
    })
}

/** Resolve just the addressed publication. Transaction directories cannot be
 * addressed, and reading a file never enumerates or recovers its neighbours.
 * Recovery checks only the deterministic backup of the addressed root. */
export function publishedFileRoot(hash: string, file: string): string | null {
  if (!TOKEN_HASH_RE.test(hash)) throw new Error('Invalid tokenId')
  const base = resolveSyncBase()
  const user = path.join(base, 'users', hash)
  if (file.startsWith(user + path.sep)) return recoverSnapshot(user)
  const owner = path.join(base, 'projects', hash)
  const parts = path.relative(owner, file).split(path.sep)
  if (parts.length < 2 || !TOKEN_HASH_RE.test(parts[0]!)) return null
  const project = path.join(owner, parts[0]!)
  if (!file.startsWith(project + path.sep)) return null
  return recoverSnapshot(project)
}

/** Hash a project path for storage keying */
function projectHash(projectPath: string): string {
  return crypto.createHash('sha256').update(projectPath).digest('hex').slice(0, 16)
}

/** Get the user sync directory for a given token hash */
export function getUserSyncDir(hash: string): string {
  if (!TOKEN_HASH_RE.test(hash)) throw new Error('Invalid tokenId')
  return recoverSnapshot(path.join(resolveSyncBase(), 'users', hash))
}

/** Get the project sync directory for a given token hash + project path */
export function getProjectSyncDir(hash: string, projectPath: string): string {
  if (!TOKEN_HASH_RE.test(hash)) throw new Error('Invalid tokenId')
  return recoverSnapshot(path.join(resolveSyncBase(), 'projects', hash, projectHash(projectPath)))
}

// The owner's choice not to upload a home folder. Turning synchronisation off
// removes the token's snapshots (snapshot-removal.ts) and records the choice,
// so a missing snapshot reads as "start from the server's defaults" rather
// than as a failed or lost upload. The next user upload (synchronisation on
// again) recreates the user snapshot, which ends the choice.
const syncOffMarker = (hash: string) => path.join(resolveSyncBase(), 'sync-off', hash)

export function recordSyncOff(hash: string): void {
  if (!TOKEN_HASH_RE.test(hash)) throw new Error('Invalid tokenId')
  fs.mkdirSync(path.dirname(syncOffMarker(hash)), { recursive: true })
  fs.writeFileSync(syncOffMarker(hash), '')
}

/** True while the owner keeps synchronisation off: no snapshot is expected. */
export function syncTurnedOff(hash: string | undefined): boolean {
  return !!hash && fs.existsSync(syncOffMarker(hash)) && !fs.existsSync(getUserSyncDir(hash))
}

/** The project was never uploaded, and the owner did not turn synchronisation off. */
export function projectSnapshotMissing(hash: string, cwd: string): boolean {
  return !fs.existsSync(path.join(getProjectSyncDir(hash, cwd), '_projectPath.txt')) && !syncTurnedOff(hash)
}
