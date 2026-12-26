import fs from 'node:fs/promises'
import path from 'node:path'
import { manifestPath } from './manifest'
import { computeProjectSlug, projectSlugPrefix } from './native-paths'

export interface ProjectOwner {
  owns(slug: string): boolean
  settingsDir(slug: string): Promise<string | null>
}

/** A CLI slug can outlive its settings directory. Match the token at its
 * actual position, never an id embedded in a workspace or session name.
 * If the CLI cut the token off, only surviving settings can prove ownership.
 * Build that index once per request, never once per project folder. */
export async function projectOwner(base: string, tokenId: string): Promise<ProjectOwner> {
  if (!/[a-zA-Z0-9]/.test(tokenId)) return { owns: () => false, settingsDir: async () => null }
  const token = tokenId.replace(/[^a-zA-Z0-9]/g, '-')
  const prefix = projectSlugPrefix(path.join(base, token))
  if (prefix !== null) {
    return {
      owns: (slug) => slug.startsWith(prefix),
      async settingsDir(slug) {
        if (!slug.startsWith(prefix)) return null
        // Older servers could rebuild a chat's folder under another spelling
        // of the same slug. The one with the chat's list of engines is the
        // chat; the empty copy would open a chat of several engines as Claude's.
        let first: string | null = null
        for await (const { dir } of settingsDirs(base, token, false)) {
          if (computeProjectSlug(dir) !== slug) continue
          const listed = await fs.access(manifestPath(dir)).then(
            () => true,
            () => false,
          )
          if (listed) return dir
          first ??= dir
        }
        return first
      },
    }
  }
  // The CLI hash is only 32 bits. Reject ambiguous names even when one
  // candidate belongs to the caller. Never choose by directory order.
  const index = new Map<string, string | null>()
  for await (const { dir, owned } of settingsDirs(base, token, true)) {
    const slug = computeProjectSlug(dir)
    index.set(slug, owned && !index.has(slug) ? dir : null)
  }
  return { owns: (slug) => !!index.get(slug), settingsDir: async (slug) => index.get(slug) ?? null }
}

/** The session directories of a token (`includeOthers`: of every token). */
export async function* settingsDirs(base: string, token: string, includeOthers: boolean) {
  const dirs = await fs.readdir(base, { withFileTypes: true }).catch(() => [])
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue
    // Legacy reconstruction wrote underscores in place of the UUID hyphens.
    const name = dir.name.replace(/_/g, '-')
    const owned = name === token || name.startsWith(token + '-')
    if (!owned && !includeOthers) continue
    const root = path.join(base, dir.name)
    const sessions = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
    for (const session of sessions) {
      if (session.isDirectory()) yield { dir: path.join(root, session.name), owned }
    }
  }
}
