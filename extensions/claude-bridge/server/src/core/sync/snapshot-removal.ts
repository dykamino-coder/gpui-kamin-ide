import { invalidateRules } from './rule-index'
// Removing everything the server keeps of a token's uploads, when the client
// turns its home-folder synchronisation off: the live user snapshot, its
// `.previous` and `.candidate-*` siblings (startup recovery would otherwise
// bring one of them back), and every project snapshot of the token. New
// sessions then start without the earlier copy, from the server's defaults,
// and their synced instruction blocks are removed (pty/synced-instructions.ts).
import fs from 'node:fs'
import path from 'node:path'
import type { Hono } from 'hono'
import { debugLog } from '../logging'
import { withSyncSnapshotLock } from './lock'
import { requireOwnedToken } from './access'
import { createSyncRoutes } from './routes'
import { registerDownloadMirrorRoute } from './download-mirrors'
import { registerCompatibilityRoute } from './plugin-compatibility'
import { recordSyncOff, resolveSyncBase } from './storage'

const TOKEN_HASH_RE = /^[a-f0-9]{16}$/

/** The number of snapshot directories removed. */
export function removeSyncSnapshots(hash: string, base = resolveSyncBase()): number {
  if (!TOKEN_HASH_RE.test(hash)) throw new Error('Invalid tokenId')
  const users = path.join(base, 'users')
  invalidateRules(path.join(users, hash))
  const targets = [path.join(base, 'projects', hash)]
  if (fs.existsSync(users))
    for (const name of fs.readdirSync(users))
      if (name === hash || name.startsWith(`${hash}.`)) targets.push(path.join(users, name))
  let removed = 0
  for (const target of targets) {
    if (!fs.existsSync(target)) continue
    fs.rmSync(target, { recursive: true, force: true })
    removed++
  }
  debugLog('[sync] Removed synced snapshots', { tokenId: hash, removed })
  return removed
}

/** The sync API with `DELETE /api/sync/:tokenId`: the token's own bearer
 *  removes its snapshots, under the same lock as its uploads. */
export function createSyncApi(): Hono {
  const api = createSyncRoutes()
  registerCompatibilityRoute(api)
  registerDownloadMirrorRoute(api)
  api.delete('/api/sync/:tokenId', async (c) => {
    const authError = await requireOwnedToken(c)
    if (authError) return authError
    const hash = c.req.param('tokenId')
    const removed = await withSyncSnapshotLock(hash, async () => {
      const count = removeSyncSnapshots(hash)
      // Missing snapshots of this token now mean the owner's choice (storage.ts).
      recordSyncOff(hash)
      return count
    })
    return c.json({ ok: true, removed })
  })
  return api
}
