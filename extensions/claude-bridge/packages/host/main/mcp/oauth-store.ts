// The sign-ins of connectors, in Bridge's `credentials.json` (0600):
//   "mcpOAuth": { "<serverName>|<hash of the address>": {
//     serverName, serverUrl, accessToken, refreshToken, expiresAt, clientId, clientSecret,
//     discoveryState: { authorizationServerUrl, resourceMetadataUrl, oauthMetadataFound } } }
// An entry is found by its address. One without a token keeps the client that
// was registered for the connector: some services let only known programs register.
import fs from 'fs'
import { retryHeld } from '@kamin/bridge-client/node'
import path from 'path'
import crypto from 'crypto'
import { app, safeStorage } from '@kaminide/host-compat'
import type { OAuthTokens } from './oauth-flow'
import { changeOwn, readOwn } from '../own-files'

export interface StoredTokens extends OAuthTokens {
  /** Issuer/authorization server URL this token belongs to. */
  authServerUrl?: string
  /** Last time the tokens were refreshed (epoch ms). */
  lastRefreshAt?: number
  /** Copied through so callers that have only the serverId can still access
   *  the dynamically-registered clientId/clientSecret used to refresh. */
  clientId?: string
  clientSecret?: string
}

export interface TokenContext {
  serverName: string
  serverUrl: string
  authServerUrl?: string
}

interface SignInEntry {
  serverName?: string
  serverUrl?: string
  accessToken?: string
  refreshToken?: string
  expiresAt?: number
  clientId?: string
  clientSecret?: string
  discoveryState?: {
    authorizationServerUrl?: string
    resourceMetadataUrl?: string
    oauthMetadataFound?: boolean
  }
}

function hashUrl(url: string): string {
  return crypto.createHash('sha256').update(url).digest('hex').slice(0, 16)
}

function normalizeUrl(url: string): string {
  return url.replace(/\/$/, '')
}

/** The key of the entry for this address, whatever name it was saved under. */
function findKeyByServerUrl(map: Record<string, SignInEntry>, serverUrl: string): string | null {
  const target = normalizeUrl(serverUrl)
  for (const [k, v] of Object.entries(map)) {
    const u = typeof v?.serverUrl === 'string' ? normalizeUrl(v.serverUrl) : ''
    if (u === target) return k
  }
  return null
}

// The legacy read can yield before its batch enters the file queue.
export async function saveTokens(ctx: TokenContext, tokens: StoredTokens) {
  if (migrating) await migrating
  return changeOwn('credentials', creds => store(creds, ctx, tokens))
}

function store(creds: Record<string, any>, ctx: TokenContext, tokens: StoredTokens): void {
  if (!creds.mcpOAuth) creds.mcpOAuth = {}
  const mcpOAuth = creds.mcpOAuth as Record<string, SignInEntry>
  const existingKey = findKeyByServerUrl(mcpOAuth, ctx.serverUrl)
  const key = existingKey ?? `${ctx.serverName}|${hashUrl(ctx.serverUrl)}`
  const prev = mcpOAuth[key] ?? {}

  const entry: SignInEntry = {
    serverName: ctx.serverName,
    serverUrl: ctx.serverUrl,
    accessToken: tokens.access_token,
  }
  if (tokens.refresh_token !== undefined) entry.refreshToken = tokens.refresh_token
  if (tokens.expires_at !== undefined) entry.expiresAt = tokens.expires_at
  // Preserve existing clientId/secret if the incoming tokens object doesn't carry them.
  entry.clientId = tokens.clientId ?? prev.clientId
  entry.clientSecret = tokens.clientSecret ?? prev.clientSecret
  entry.discoveryState = {
    ...(prev.discoveryState ?? {}),
    ...(ctx.authServerUrl ? { authorizationServerUrl: ctx.authServerUrl } : {}),
  }

  mcpOAuth[key] = entry
}

export function loadTokens(serverUrl: string): StoredTokens | null {
  const creds = readOwn('credentials')
  if (!creds.mcpOAuth) return null
  const map = creds.mcpOAuth as Record<string, SignInEntry>
  const key = findKeyByServerUrl(map, serverUrl)
  if (!key) return null
  const e = map[key]
  if (!e?.accessToken || typeof e.accessToken !== 'string') return null
  const out: StoredTokens = { access_token: e.accessToken }
  if (e.refreshToken) out.refresh_token = e.refreshToken
  if (typeof e.expiresAt === 'number') out.expires_at = e.expiresAt
  if (e.clientId) out.clientId = e.clientId
  if (e.clientSecret) out.clientSecret = e.clientSecret
  if (e.discoveryState?.authorizationServerUrl) out.authServerUrl = e.discoveryState.authorizationServerUrl
  return out
}

/** The client registered for this address. */
export function registrationFor(serverUrl: string): { clientId: string; clientSecret?: string } | undefined {
  const map = (readOwn('credentials').mcpOAuth ?? {}) as Record<string, SignInEntry>
  const { clientId, clientSecret } = map[findKeyByServerUrl(map, serverUrl) ?? ''] ?? {}
  return clientId ? { clientId, ...(clientSecret ? { clientSecret } : {}) } : undefined
}

export async function deleteTokens(serverUrl: string) {
  if (migrating) await migrating
  return changeOwn('credentials', creds => {
    const map = creds.mcpOAuth as Record<string, SignInEntry> | undefined
    if (!map) return false
    const key = findKeyByServerUrl(map, serverUrl)
    if (!key) return false
    delete map[key]
  })
}

/** One-shot migration from the legacy `<userData>/mcp-oauth-tokens.json`
 *  encrypted store into `credentials.json`. Reads each
 *  entry, decrypts via `safeStorage`, and writes it there.
 *  Safe to call repeatedly — if the source file is absent, nothing happens. */
export function migrateLegacyStore(resolver: (tokens: StoredTokens) => TokenContext | null): Promise<number> {
  return migrating ??= migrate(resolver).finally(() => { migrating = undefined })
}

let migrating: Promise<number> | undefined
async function migrate(resolver: (tokens: StoredTokens) => TokenContext | null): Promise<number> {
  const legacyPath = path.join(app.getPath('userData'), 'mcp-oauth-tokens.json')
  let raw: string
  try { raw = await fs.promises.readFile(legacyPath, 'utf-8') } catch { return 0 }
  let parsed: Record<string, string>
  try { parsed = JSON.parse(raw) } catch { return 0 }
  if (!parsed || typeof parsed !== 'object') return 0

  const matched: [TokenContext, StoredTokens][] = []
  for (const [, blob] of Object.entries(parsed)) {
    if (typeof blob !== 'string') continue
    let plain: string | null = null
    if (blob.startsWith('enc:') && safeStorage.isEncryptionAvailable()) {
      try { plain = safeStorage.decryptString(Buffer.from(blob.slice(4), 'base64')) } catch { /* skip */ }
    } else if (blob.startsWith('b64:')) {
      try { plain = Buffer.from(blob.slice(4), 'base64').toString('utf-8') } catch { /* skip */ }
    }
    if (!plain) continue
    let tokens: StoredTokens
    try { tokens = JSON.parse(plain) as StoredTokens } catch { continue }
    // The legacy file is keyed by the in-memory serverId which changes every
    // run. Resolve via the decoded token body instead (authServerUrl match).
    const ctx = resolver(tokens)
    if (!ctx) continue
    matched.push([ctx, tokens])
  }

  if (matched.length) await changeOwn('credentials', creds => {
    for (const [ctx, tokens] of matched) store(creds, ctx, tokens)
  })

  // Rename the old file so we don't re-run migration on every startup.
  try { await retryHeld(() => fs.promises.rename(legacyPath, legacyPath + '.migrated')) } catch { /* noop */ }
  return matched.length
}
