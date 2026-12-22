import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { engineDrivers } from '../pty/engine-drivers'
import { engineEnabled } from '../engine/engine-enablement'
import { getProjectSyncDir, getUserSyncDir, publishedProjects } from './storage'
import { warnLog } from '../logging'
import type { SyncUserData } from '../types/pty'
import { forget, renamedTree, treeFingerprint as fingerprint } from './content-identity'

export interface ConfigurationRejection {
  engine: string
  projectPath: string
  error: string
}

// An engine's verdict depends only on the token, the project path and the
// content of the user and project roots. A user upload re-checks every
// published project, so repeating unchanged checks would block the event loop
// for seconds per upload (32 projects x ~0.4 s on the acceptance stand).
const verdicts = new Map<string, { content: string; error?: string }>()

// The upload each published tree was last built from, and that tree's content.
const published = new Map<string, { upload: string; tree: string }>()

// Eviction only forces a fresh content check. Do not retain every project
// path and engine verdict ever seen by a long-running server.
function cache<T>(entries: Map<string, T>, key: string, value: T) {
  entries.delete(key)
  entries.set(key, value)
  if (entries.size > 4096) entries.delete(entries.keys().next().value!)
}

/** The caller owns the per-user snapshot lock throughout this transaction.
 *  `upload` identifies the request content: the same upload onto the tree it
 *  built last is `unchanged`, needs no copy and no writes (the caller skips
 *  them), and only has its verdicts reported. */
export async function configurationTransaction(
  tokenHash: string,
  cwd?: string,
  upload?: string,
  replacement?: Partial<Pick<SyncUserData, 'skills' | 'rules'>>,
) {
  const destination = cwd ? getProjectSyncDir(tokenHash, cwd) : getUserSyncDir(tokenHash)
  await fsp.mkdir(path.dirname(destination), { recursive: true })
  const last = upload === undefined ? undefined : published.get(destination)
  const unchanged =
    !!last && last.upload === upload && fs.existsSync(destination) && (await fingerprint(destination)) === last.tree
  let candidate = destination
  if (!unchanged) {
    candidate = await fsp.mkdtemp(`${destination}.candidate-`)
    try {
      if (fs.existsSync(destination)) {
        // Upload routes rebuild these top-level maps. Partial clients may
        // omit skills and user rules. Preserve unknown files and nested names.
        const replaced = new Set(['agents', 'commands', 'plugins'])
        if (replacement?.skills !== undefined) replaced.add('skills')
        if (cwd || replacement?.rules !== undefined) replaced.add('rules')
        await fsp.cp(destination, candidate, {
          recursive: true,
          filter: replacement ? (file) => !replaced.has(path.relative(destination, file)) : undefined,
        })
      }
    } catch (error) {
      await fsp.rm(candidate, { recursive: true, force: true })
      throw error
    }
  }
  let committed = unchanged
  const checks = new Map<string, 'accepted' | 'rejected'>()
  const revisions = new Map<string, string>()
  const configurationErrors: ConfigurationRejection[] = []
  return {
    directory: candidate,
    revision: (project: string) => revisions.get(project),
    previousSkills: path.join(destination, 'skills'),
    validation: (engine: string, project: string) => checks.get(JSON.stringify([tokenHash, engine, project])),
    unchanged,
    configurationErrors,
    async commit() {
      const candidateContent = unchanged ? last.tree : await fingerprint(candidate)
      const changed = !unchanged && (await fingerprint(destination)) !== candidateContent
      const projects = new Set<string>(cwd ? [cwd] : [''])
      if (!cwd) {
        for (const project of publishedProjects(tokenHash)) projects.add(project.projectPath)
      }
      const fixedRoot = cwd ? getUserSyncDir(tokenHash) : undefined
      const fixedContent = fixedRoot ? await fingerprint(fixedRoot) : ''
      for (const project of projects) {
        const projectRoot = cwd ? candidate : project ? getProjectSyncDir(tokenHash, project) : undefined
        const roots = { user: fixedRoot ?? candidate, project: projectRoot }
        const content = cwd
          ? `${fixedContent}:${candidateContent}`
          : `${candidateContent}:${projectRoot ? await fingerprint(projectRoot) : ''}`
        // Both routes identify the same overlay by its user and project contents.
        revisions.set(project, content)
        for (const driver of engineDrivers()) {
          if (!engineEnabled(driver.id) || !driver.userConfiguration?.validate) continue
          const key = JSON.stringify([tokenHash, driver.id, project])
          let verdict = verdicts.get(key)
          if (verdict?.content !== content) {
            verdict = { content }
            try {
              driver.userConfiguration.validate(tokenHash, project, roots)
            } catch (error) {
              verdict.error = String(error)
            }
            cache(verdicts, key, verdict)
          }
          checks.set(key, verdict.error === undefined ? 'accepted' : 'rejected')
          if (verdict.error !== undefined)
            configurationErrors.push({ engine: driver.id, projectPath: project, error: verdict.error })
        }
      }
      // Source files are shared. Conversion rejection belongs to the engine's
      // transaction and must not prevent another engine from accepting them.
      if (!changed) {
        if (upload !== undefined) cache(published, destination, { upload, tree: candidateContent })
        return false
      }
      const backup = `${destination}.previous`
      // A failed cleanup must not let the next publication overwrite a backup.
      if (fs.existsSync(backup)) fs.rmSync(backup, { recursive: true })
      const existed = fs.existsSync(destination)
      if (existed) fs.renameSync(destination, backup)
      try {
        fs.renameSync(candidate, destination)
        committed = true
      } catch (error) {
        if (existed) fs.renameSync(backup, destination)
        throw error
      }
      try {
        fs.rmSync(backup, { recursive: true, force: true })
      } catch (error) {
        warnLog('Configuration published; previous snapshot cleanup deferred', { destination, error: String(error) })
      }
      renamedTree(candidate, destination)
      if (upload !== undefined) cache(published, destination, { upload, tree: candidateContent })
      else published.delete(destination)
      return true
    },
    dispose() {
      if (committed) return
      forget(candidate)
      fs.rmSync(candidate, { recursive: true, force: true })
    },
  }
}
