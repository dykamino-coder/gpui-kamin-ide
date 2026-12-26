// Who may read or replace the files a token publishes: its owner only.
import type { Context } from 'hono'
import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { resolveToken } from '../auth/tokens'
import { warnLog } from '../logging'

const TOKEN_HASH_RE = /^[a-f0-9]{16}$/

/** The refusal to send, or null when the request comes from the owner. */
export async function requireOwnedToken(c: Context): Promise<Response | null> {
  const hash = c.req.param('tokenId')
  if (!hash || !TOKEN_HASH_RE.test(hash)) return c.json({ error: 'Invalid tokenId' }, 400)
  const request = { tokenId: hash, method: c.req.method, path: c.req.path }
  const auth = c.req.header('Authorization') || ''
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  if (!bearer || !(await resolveToken(bearer))) {
    warnLog('[sync] Rejected unauthenticated request', {
      ...request,
      reason: bearer ? 'unknown_bearer' : 'missing_bearer',
    })
    return c.json({ error: 'Unauthorized' }, 401)
  }
  if (tokenHash(bearer) !== hash) {
    warnLog('[sync] Rejected request for a different token owner', request)
    return c.json({ error: 'Forbidden' }, 403)
  }
  return null
}
