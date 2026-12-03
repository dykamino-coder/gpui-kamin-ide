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
  if (fs.existsSync(target)) return target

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

  return target
}

const TOKEN_HASH_RE = /^[a-f0-9]{16}$/

/** Publication uses a stable sibling so a fresh process can recover it.
 * Callers serialize configuration operations with the per-user snapshot lock.
 * The two publication renames are synchronous: no reader in this process can
 * enter between them. Recovery errors propagate instead of exposing empty data.
 */
function recoverSnapshot(destination: string): string {
  const previous = `${destination}.previous`
  if (!fs.existsSync(previous)) return destination
  if (!fs.existsSync(destination)) fs.renameSync(previous, destination)
  else {
    try {
      fs.rmSync(previous, { recursive: true, force: true })
    } catch (error) {
      warnLog('Configuration recovery cleanup deferred', { destination, error: String(error) })
    }
  }
  return destination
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
