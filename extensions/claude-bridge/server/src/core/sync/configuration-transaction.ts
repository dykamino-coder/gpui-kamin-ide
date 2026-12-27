import { invalidateRules } from './rule-index'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { getProjectSyncDir, getUserSyncDir, retiredSnapshot } from './storage'
import { warnLog } from '../logging'
import type { SyncUserData } from '@kamin/bridge-contracts/sync-types'
import type { preparePluginChange } from './plugin-change'
import { forget, renamedTree, treeFingerprint as fingerprint } from './content-identity'

// The upload each published tree was last built from, and that tree's content.
const published = new Map<string, { upload: string; tree: string }>()

// Eviction only forces a fresh content check. Do not retain every project
// path ever seen by a long-running server.
function cache<T>(entries: Map<string, T>, key: string, value: T) {
  entries.delete(key)
  entries.set(key, value)
  if (entries.size > 4096) entries.delete(entries.keys().next().value!)
}

const destinationOf = (tokenHash: string, cwd?: string) =>
  cwd ? getProjectSyncDir(tokenHash, cwd) : getUserSyncDir(tokenHash)

/** The tree at `destination`, when `upload` built it last and nothing touched it since. */
async function builtBy(destination: string, upload: string | undefined): Promise<string | undefined> {
  const last = upload === undefined ? undefined : published.get(destination)
  if (!last || last.upload !== upload || !fs.existsSync(destination)) return
  return (await fingerprint(destination)) === last.tree ? last.tree : undefined
}

/** A transaction with nothing to write, when `upload` is what built the
 *  published tree; undefined when its content has to be sent. */
export async function repeatedTransaction(tokenHash: string, cwd: string | undefined, upload: string) {
  const destination = destinationOf(tokenHash, cwd)
  const tree = await builtBy(destination, upload)
  return tree === undefined
    ? undefined
    : transactionOn({ tokenHash, cwd, upload, destination, candidate: destination, tree })
}

/** The caller owns the per-user snapshot lock throughout this transaction.
 *  `upload` identifies the request content: the same upload onto the tree it
 *  built last is `unchanged` and needs no copy and no writes (the caller skips
 *  them).
 *
 *  No engine checks the content here: each converts it for its own chats when
 *  they take it (refresh-configurations.ts), and tells a chat what it refused.
 *  Checking it for every published project held up all chats for seconds. */
export async function configurationTransaction(
  tokenHash: string,
  cwd?: string,
  upload?: string,
  replacement?: Partial<Pick<SyncUserData, 'skills' | 'rules'>>,
) {
  const destination = destinationOf(tokenHash, cwd)
  await fsp.mkdir(path.dirname(destination), { recursive: true })
  const tree = await builtBy(destination, upload)
  let candidate = destination
  if (tree === undefined) {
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
  return transactionOn({ tokenHash, cwd, upload, destination, candidate, tree })
}

/** `tree` is the published content when the upload repeats it. */
function transactionOn(on: {
  tokenHash: string
  cwd: string | undefined
  upload: string | undefined
  destination: string
  candidate: string
  tree: string | undefined
}) {
  const { tokenHash, cwd, upload, destination, candidate, tree } = on
  const unchanged = tree !== undefined
  let committed = unchanged
  const revisions = new Map<string, string>()
  return {
    directory: candidate,
    revision: (project: string) => revisions.get(project),
    previousSkills: path.join(destination, 'skills'),
    unchanged,
    /** `open`: the folders of the open chats, whose content they compare by. */
    async commit(open: Iterable<string>, plugins?: ReturnType<typeof preparePluginChange>) {
      const candidateContent = tree ?? (await fingerprint(candidate, plugins?.fromUser ? undefined : plugins?.digest))
      const changed = !unchanged && (await fingerprint(destination)) !== candidateContent
      const fixedRoot = cwd ? getUserSyncDir(tokenHash) : undefined
      const fixedContent = fixedRoot ? await fingerprint(fixedRoot, plugins?.fromUser ? plugins.digest : undefined) : ''
      // Both routes identify the same overlay by its user and project contents.
      for (const project of new Set(cwd ? [cwd] : open)) {
        const projectRoot = project ? getProjectSyncDir(tokenHash, project) : undefined
        revisions.set(
          project,
          cwd
            ? `${fixedContent}:${candidateContent}`
            : `${candidateContent}:${projectRoot ? await fingerprint(projectRoot) : ''}`,
        )
      }
      if (!changed) {
        if (upload !== undefined) cache(published, destination, { upload, tree: candidateContent })
        return false
      }
      const backup = `${destination}.previous`
      // A failed cleanup must not let the next publication overwrite a backup.
      if (fs.existsSync(backup)) fs.renameSync(backup, retiredSnapshot(destination))
      const existed = fs.existsSync(destination)
      if (existed) fs.renameSync(destination, backup)
      try {
        fs.renameSync(candidate, destination)
        invalidateRules(destination)
        committed = true
      } catch (error) {
        if (existed) fs.renameSync(backup, destination)
        throw error
      }
      plugins?.apply()
      renamedTree(candidate, destination)
      if (upload !== undefined) cache(published, destination, { upload, tree: candidateContent })
      else published.delete(destination)
      // A `.previous` left here would be removed by the next reader, all at once.
      const retired = retiredSnapshot(destination)
      try {
        if (existed) fs.renameSync(backup, retired)
        await fsp.rm(retired, { recursive: true, force: true })
      } catch (error) {
        warnLog('Configuration published; previous snapshot cleanup deferred', { destination, error: String(error) })
      }
      return true
    },
    async dispose() {
      if (committed) return
      forget(candidate)
      await fsp.rm(candidate, { recursive: true, force: true })
    },
  }
}
