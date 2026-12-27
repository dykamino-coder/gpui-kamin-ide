// The plugins of a session. A CLI keeps the plugins it started with, so their
// files are one immutable copy per content, and a session's folder links to it:
// a large plugin is copied once, not for every chat and every upload.
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { warnLog } from '../logging'
import { treeFingerprint } from '../sync/content-identity'
import { resolveSyncBase } from '../sync/storage'
import { getAllSessions } from './session-core'
import { SESSION_PLUGINS } from './session-paths'
import { userConfigSnapshot } from './user-config-snapshot'

/** A session that is starting has its link before it is among the live ones. */
const STARTING_MS = 60 * 60 * 1000

const generationsRoot = () => path.join(resolveSyncBase(), 'plugin-generations')
const building = new Map<string, Promise<string>>()

/** Links the plugins published for `cwd` into a session that is about to start.
 *  The caller owns the snapshot lock: the published tree does not change meanwhile. */
export async function linkSessionPlugins(settingsDir: string, tokenHash: string, cwd: string | undefined) {
  const link = path.join(settingsDir, SESSION_PLUGINS)
  const { pluginRoot } = userConfigSnapshot(tokenHash, cwd)
  const plugins = await fsp.readdir(pluginRoot).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const fingerprint = await treeFingerprint(pluginRoot)
  const generation = plugins.length ? await generationOf(pluginRoot, fingerprint) : undefined
  // Also a copy left by an earlier version.
  await fsp.rm(link, { recursive: true, force: true })
  if (!generation) return fingerprint
  await fsp.mkdir(settingsDir, { recursive: true })
  await fsp.symlink(generation, link, process.platform === 'win32' ? 'junction' : 'dir')
  return fingerprint
}

async function generationOf(pluginRoot: string, fingerprint: string): Promise<string> {
  const target = path.join(generationsRoot(), fingerprint)
  let build = building.get(target)
  if (!build) {
    build = ensureGeneration(pluginRoot, target).finally(() => building.delete(target))
    building.set(target, build)
  }
  return build
}

async function ensureGeneration(pluginRoot: string, target: string): Promise<string> {
  const now = new Date()
  // The time of its last use keeps it from being removed before the session is live.
  const known = await fsp.utimes(target, now, now).then(
    () => true,
    () => false,
  )
  if (known) return target
  const staging = `${target}.${crypto.randomUUID()}`
  try {
    await fsp.cp(pluginRoot, staging, { recursive: true })
    await fsp.rename(staging, target)
  } catch (error) {
    await fsp.rm(staging, { recursive: true, force: true })
    throw error
  }
  void removeUnused(target).catch((error) => warnLog('Unused plugin copies were not removed', { error: String(error) }))
  return target
}

/** Removes the copies no session runs with. */
async function removeUnused(created: string): Promise<void> {
  const used = new Set([created])
  for (const session of getAllSessions()) {
    const target = await fsp.readlink(path.join(session.settingsDir, SESSION_PLUGINS)).catch(() => undefined)
    if (target) used.add(path.resolve(target))
  }
  for (const name of await fsp.readdir(generationsRoot())) {
    const generation = path.join(generationsRoot(), name)
    if (used.has(generation)) continue
    const stat = await fsp.stat(generation).catch(() => undefined)
    if (stat && Date.now() - stat.mtimeMs > STARTING_MS) await fsp.rm(generation, { recursive: true, force: true })
  }
}
