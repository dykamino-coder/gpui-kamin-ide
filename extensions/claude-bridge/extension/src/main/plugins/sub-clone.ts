// ============================================================================
// Sub-clone update helpers for marketplace plugins whose `source` is a git URL.
// `<marketplaceBaseDir>/plugins/<pluginName>/` is populated by
// `resolvePluginSource` on first browse (shallow clone). These helpers handle
// the update side: `git pull --ff-only` and optional installed-cache refresh.
// ============================================================================

import fs from 'fs'
import path from 'path'
import { publishPlugin } from './publish'
import { readJsonObject } from '@kamin/bridge-host/main/json-settings'
import { redactUrlsInText } from '@kamin/bridge-host/main/marketplace/url-auth'
import { runGit } from '@kamin/bridge-host/main/lib/git-async'

export interface SubClonePullResult {
  pluginName: string
  ok: boolean
  changed?: boolean
  revision?: string
  error?: string
  skipped?: 'no-git' | 'not-present'
}

/** Pull a single sub-clone. Silent if the plugin dir isn't a git checkout
 *  (legacy inline plugin, or plugin-as-directory source) — nothing to pull.
 *  Auth is already baked into `.git/config` from the initial clone.
 *  Async via spawn so the main-process event loop keeps responding. */
export async function pullSubClone(baseDir: string, pluginName: string): Promise<SubClonePullResult> {
  if (!pluginName || /[\\/:]/.test(pluginName) || /^[. ]+$/.test(pluginName)) return { pluginName, ok: false, error: 'Invalid plugin name' }
  const pluginDir = path.join(baseDir, 'plugins', pluginName)
  if (!fs.existsSync(pluginDir)) {
    return { pluginName, ok: true, skipped: 'not-present' }
  }
  if (!fs.existsSync(path.join(pluginDir, '.git'))) {
    return { pluginName, ok: true, skipped: 'no-git' }
  }
  try {
    const { stdout } = await runGit(['pull', '--ff-only'], { cwd: pluginDir, timeoutMs: 60_000 })
    const changed = !/Already up to date\.?/i.test(stdout)
    // Record only a validated revision after the successful pull. An unchanged
    // pull can still need cache repair after an interrupted previous launch.
    const revisionResult = await runGit(['rev-parse', 'HEAD'], { cwd: pluginDir, timeoutMs: 10_000 })
    const revision = revisionResult.stdout.trim()
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(revision)) return { pluginName, ok: false, error: 'Cannot identify plugin source revision' }
    return { pluginName, ok: true, changed, revision }
  } catch (err: any) {
    const stderrRaw = typeof err?.stderr === 'string' ? err.stderr : ''
    return { pluginName, ok: false, error: redactUrlsInText(stderrRaw || (err instanceof Error ? err.message : String(err))).slice(0, 500) }
  }
}

/** Iterate every sub-clone in `<baseDir>/plugins/` and pull each. Used by
 *  marketplace refresh to keep git-sourced plugins current. Sequential to
 *  avoid hammering the remote, but yields between each clone so the main
 *  event loop stays responsive. */
export async function pullAllSubClones(baseDir: string): Promise<SubClonePullResult[]> {
  const pluginsDir = path.join(baseDir, 'plugins')
  if (!fs.existsSync(pluginsDir)) return []
  let entries: string[] = []
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true })
      .filter(e => e.isDirectory() && !e.name.startsWith('.bridge-clone-'))
      .map(e => e.name)
  } catch { return [] }
  const results: SubClonePullResult[] = []
  for (const name of entries) {
    results.push(await pullSubClone(baseDir, name))
  }
  return results
}

// An unchanged pull can still need a repair after a failed previous copy.
// A missing revision must never turn a background refresh into a new install.
export async function syncPluginCacheFromSubClone(
  pluginName: string, marketplace: string, baseDir: string, revision?: string,
) {
  try {
    if (!revision) throw new Error('Missing plugin revision')
    const source = path.join(baseDir, 'plugins', pluginName)
    const manifest = readJsonObject(path.join(source, '.claude-plugin', 'plugin.json'))
    const market = manifest.version ? undefined : readJsonObject(path.join(baseDir, '.claude-plugin', 'marketplace.json'))
    const entry = market?.plugins?.find((p: { name: string }) => p.name === pluginName)
    const version = String(manifest.version ?? entry?.version ?? '1.0.0')
    const publication = await publishPlugin({ name: pluginName, marketplace, version, source, preserveEnabled: true, update: { revision, manifest } })
    return { ok: true as const, changed: !!publication, version, publication }
  } catch (error) {
    return { ok: false as const, changed: false, error: error instanceof Error ? error.message : String(error) }
  }
}
