// Bridge's settings layout is also needed by the dashboard without loading PTY drivers.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeProjectSlug } from '../conversation/native-paths'

export const SESSIONS_BASE = path.join(os.homedir(), '.claude', 'bridge-sessions')

/**
 * Convert a user path like "C:\Users\alice\Projects\my-app" into a safe dir name suffix.
 * Result: "C_Users_alice_Projects_my-app" (truncated to 80 chars max).
 */
export function sanitizeDirName(userPath: string): string {
  return userPath
    .replace(/^[A-Za-z]:/, (m) => m.charAt(0)) // C: → C
    .replace(/[\\/:*?"<>|]+/g, '_') // unsafe chars → underscore
    .replace(/_+/g, '_') // collapse multiple underscores
    .replace(/^_|_$/g, '') // trim leading/trailing underscores
    .slice(0, 80)
}

/** The session's plugins, beside its other files (session-plugin-generation.ts). */
export const SESSION_PLUGINS = '.bridge-plugins'

/** Cross-platform basename: handles both / and \ separators (server may
 *  run on Linux with Windows paths inside JSONL). */
export function xbasename(p: string): string {
  const parts = p.split(/[/\\]/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1]! : ''
}

/** An existing token directory under SESSIONS_BASE whose slug is `slug`. */
function findTokenDirBySlug(slug: string): string | null {
  try {
    for (const entry of fs.readdirSync(SESSIONS_BASE, { withFileTypes: true })) {
      if (entry.isDirectory() && computeProjectSlug(path.join(SESSIONS_BASE, entry.name)) === slug) return entry.name
    }
  } catch {
    /* no base yet */
  }
  return null
}

/**
 * Reverse a slug back to a filesystem path. The slug is the CLI's project
 * folder name (`computeProjectSlug`) so we can't perfectly reverse, but we
 * know the prefix is SESSIONS_BASE and the trailing
 * 36-char block is a UUID (preserved literally — its hyphens survive the
 * slugify pass since they were already hyphens).
 *
 * After the base prefix the structure is TOKEN_DIR/SESSION_UUID, where
 * TOKEN_DIR = `<tokenId>[-<sanitizeDirName(cwd)>]`. Every candidate has the
 * same slug, so the CLI finds the transcript either way; the choice only
 * decides whether a DUPLICATE token directory appears (INC-2026-0070 side
 * issue: an underscored copy of the token id next to the real one). In order
 * of fidelity:
 * 1. an existing token directory with this exact slug (the usual case: the
 *    token's other sessions keep it alive);
 * 2. the caller's token id restored literally when the slug starts with it
 *    (its hyphens are real), the cwd remainder with -→_ because
 *    sanitizeDirName produces underscores;
 * 3. legacy: the whole token segment with -→_.
 *
 * A candidate whose own project folder name is not `slug` is refused: the CLI
 * would look for the transcript elsewhere and the resume would fail in a new,
 * wrongly named directory. A name the CLI cut and hashed (past 200 characters)
 * has lost the session id, so it cannot be rebuilt at all.
 */
export function reverseSlugToPath(slug: string, tokenId?: string): string | null {
  const rebuilt = reverseSlugCandidate(slug, tokenId)
  return rebuilt !== null && computeProjectSlug(rebuilt) === slug ? rebuilt : null
}

function reverseSlugCandidate(slug: string, tokenId?: string): string | null {
  const basePath = path.resolve(SESSIONS_BASE)
  const baseSlug = computeProjectSlug(basePath)
  if (!slug.startsWith(baseSlug + '-')) return null

  const remainder = slug.slice(baseSlug.length + 1)
  const uuidMatch = remainder.match(/^(.+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/)
  if (!uuidMatch) {
    // No UUID found — treat entire remainder as token dir name
    return path.join(SESSIONS_BASE, remainder)
  }
  const tokenDirSlug = uuidMatch[1]!
  const sessionUuid = uuidMatch[2]!
  const existing = findTokenDirBySlug(`${baseSlug}-${tokenDirSlug}`)
  if (existing) return path.join(SESSIONS_BASE, existing, sessionUuid)
  const tokenSlug = tokenId ? tokenId.replace(/[^a-zA-Z0-9]/g, '-') : ''
  if (tokenId && tokenSlug && (tokenDirSlug === tokenSlug || tokenDirSlug.startsWith(tokenSlug + '-'))) {
    const rest = tokenDirSlug.slice(tokenSlug.length + 1)
    const tokenDirName = rest ? `${tokenId}-${rest.replace(/-/g, '_')}` : tokenId
    return path.join(SESSIONS_BASE, tokenDirName, sessionUuid)
  }
  const tokenDirName = tokenDirSlug.replace(/-/g, '_')
  return path.join(SESSIONS_BASE, tokenDirName, sessionUuid)
}
