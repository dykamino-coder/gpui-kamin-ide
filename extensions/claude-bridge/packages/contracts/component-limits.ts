// One resource contract for the publishing client and the server catalog.
// Limits are per component (one skill folder), so exceeding one never disables
// another component; the publication budget keeps every sync body below what the
// server accepts, so CLAUDE.md, settings and plugins always arrive.

/** Server sync route: body and JSON node limits. */
export const SYNC_MAX_BODY_BYTES = 10 * 1024 * 1024
export const SYNC_MAX_NODES = 25_000

/** Per component: directory entries walked, one resource file, all resource text. */
export const COMPONENT_MAX_ENTRIES = 2048
export const COMPONENT_MAX_FILE_BYTES = 1024 * 1024
export const COMPONENT_MAX_BYTES = 4 * 1024 * 1024

/** What a client may send to a host to install: a plugin with all its files, as a repository has them. */
export const EXTENSION_MAX_FILES = 16_000
export const EXTENSION_MAX_BYTES = 128 * 1024 * 1024
/** What no installed plugin keeps, wherever it came from. Its dependencies stay, as in
 *  Claude Code: a hook or a connector may start from them and install nothing. */
export const EXTENSION_LEFT_OUT: readonly string[] = ['.git', '__pycache__']

/** Per sync body (user with plugins, or project): resource text and files. */
export const PUBLICATION_RESOURCE_BYTES = 6 * 1024 * 1024
export const PUBLICATION_RESOURCE_FILES = 16_000

/** A catalog holds at most the user and the project publication. */
export const CATALOG_MAX_BYTES = 2 * SYNC_MAX_BODY_BYTES

const KEY_MATERIAL = /(?:^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$|\.(?:pem|key|p12|pfx|jks|keystore|kdbx)$)/i

/**
 * Only what a component needs leaves the machine: hidden files and directories
 * (.env*, .git, editor state) and key material are never published, at any depth.
 * `relative` uses `/` separators from the component root.
 */
export function isPublishableResource(relative: string): boolean {
  const segments = relative.split('/').filter(Boolean)
  return segments.length > 0 && !segments.some((segment) => segment.startsWith('.') || KEY_MATERIAL.test(segment))
}

export interface ResourceBudget {
  canFit(bytes: number, files: number): boolean
  /** Reserve a component's resources; false leaves the budget unchanged. */
  reserve(bytes: number, files: number): boolean
}

export function createResourceBudget(
  bytes = PUBLICATION_RESOURCE_BYTES,
  files = PUBLICATION_RESOURCE_FILES,
): ResourceBudget {
  let remainingBytes = bytes
  let remainingFiles = files
  const canFit = (need: number, count: number) => need <= remainingBytes && count <= remainingFiles
  return {
    canFit,
    reserve(need, count) {
      if (!canFit(need, count)) return false
      remainingBytes -= need
      remainingFiles -= count
      return true
    },
  }
}
