// ============================================================================
// API Token Management — CRUD + fast resolve for Bearer auth
// ============================================================================

import { randomUUID } from 'node:crypto'
import type { DuckDBValue } from '@duckdb/node-api'
import { getDb } from '../stats/database/lifecycle'
import { renameSessionOwner } from '../stats/database/session-owners'

export interface ApiToken {
  id: string
  name: string
  token: string
  createdAt: string
}

/** One `api_tokens` row; all four columns are text. */
const tokenOf = (row: Record<string, DuckDBValue>): ApiToken => ({
  id: row.id as string,
  name: row.name as string,
  token: row.token as string,
  createdAt: row.created_at as string,
})

export interface ResolvedToken {
  tokenId: string
  userName: string
}

// In-memory cache: bearer token → { tokenId, userName }
// Populated lazily via async DB read; subsequent CRUD invalidates so the next
// caller re-hydrates from the DB.
let tokenCache: Map<string, ResolvedToken> | null = null

async function ensureCache(): Promise<Map<string, ResolvedToken>> {
  if (tokenCache) return tokenCache
  const d = await getDb()
  const reader = await d.runAndReadAll('SELECT id, name, token, created_at FROM api_tokens')
  const next = new Map<string, ResolvedToken>()
  for (const { id, token, name } of reader.getRowObjects().map(tokenOf)) {
    next.set(token, { tokenId: id, userName: name })
  }
  tokenCache = next
  return tokenCache
}

function invalidateCache(): void {
  tokenCache = null
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function createToken(name: string): Promise<ApiToken> {
  const id = randomUUID()
  const token = randomUUID()
  const createdAt = new Date().toISOString()
  // plugin_id kept as 'user' for backward compatibility with existing DB schema
  const d = await getDb()
  await d.run('INSERT INTO api_tokens (id, name, plugin_id, token, created_at, cache) VALUES (?, ?, ?, ?, ?, ?)', [
    id,
    name,
    'user',
    token,
    createdAt,
    1,
  ])
  invalidateCache()
  return { id, name, token, createdAt }
}

export async function deleteToken(id: string): Promise<boolean> {
  const d = await getDb()
  const countReader = await d.runAndReadAll('SELECT COUNT(*) AS n FROM api_tokens WHERE id = ?', [id])
  const n = Number((countReader.getRowObjects()[0] as { n: bigint | number }).n)
  if (n === 0) {
    invalidateCache()
    return false
  }
  await d.run('DELETE FROM api_tokens WHERE id = ?', [id])
  invalidateCache()
  return true
}

export async function listTokens(): Promise<ApiToken[]> {
  const d = await getDb()
  const reader = await d.runAndReadAll('SELECT id, name, token, created_at FROM api_tokens ORDER BY created_at DESC')
  return reader.getRowObjects().map(tokenOf)
}

/** Mask a token value for responses that must not leak the raw secret to a
 *  non-admin caller (`abcd…wxyz`). Keeps enough to recognise the token you
 *  already hold without handing an attacker a usable credential. */
export function maskToken(token: string): string {
  if (!token || token.length <= 8) return '••••'
  return `${token.slice(0, 4)}…${token.slice(-4)}`
}

/** Resolve a caller-presented token value → its own {id, name, createdAt}.
 *  Proof-of-possession: you must already hold the token, so returning its own
 *  metadata is not a leak. Used by clients that previously listed ALL tokens
 *  and matched by value (which exposed every user's raw secret). */
export async function findTokenByValue(token: string): Promise<Pick<ApiToken, 'id' | 'name' | 'createdAt'> | null> {
  if (!token) return null
  const d = await getDb()
  const reader = await d.runAndReadAll('SELECT id, name, token, created_at FROM api_tokens WHERE token = ?', [token])
  const row = reader.getRowObjects()[0]
  if (!row) return null
  const { id, name, createdAt } = tokenOf(row)
  return { id, name, createdAt }
}

export async function updateToken(id: string, patch: { name?: string }): Promise<ApiToken | null> {
  const d = await getDb()
  const existingReader = await d.runAndReadAll('SELECT name FROM api_tokens WHERE id = ?', [id])
  const existing = existingReader.getRowObjects()[0]
  if (!existing) return null

  const { name } = patch
  if (name !== undefined && name !== existing.name)
    await renameSessionOwner(d, existing.name as string, name, () =>
      d.run('UPDATE api_tokens SET name = ? WHERE id = ?', [name, id]),
    )

  invalidateCache()

  const reader = await d.runAndReadAll('SELECT id, name, token, created_at FROM api_tokens WHERE id = ?', [id])
  return tokenOf(reader.getRowObjects()[0]!)
}

// ---------------------------------------------------------------------------
// Resolve — hot path, uses cache
// ---------------------------------------------------------------------------

/** Async resolver — hydrates cache on first call. Use this for new callsites. */
export async function resolveToken(bearer: string): Promise<ResolvedToken | null> {
  const cache = await ensureCache()
  return cache.get(bearer) ?? null
}

/** Eagerly hydrate the in-memory token cache. Call once at server startup so
 *  `resolveTokenSync` works without spamming `await` on every Bearer check. */
export async function primeTokenCache(): Promise<void> {
  await ensureCache()
}
