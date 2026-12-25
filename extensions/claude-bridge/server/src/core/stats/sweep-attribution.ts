// Whose session a transcript is: the token its folder is named after, or what
// `session_tokens` already says. Every row of the session carries it, together
// with the subagent flag and the parent chat.
import type { DuckDBConnection } from '@duckdb/node-api'
import path from 'path'
import { writeSessionToken } from './database/session-owners'
import { withStatsWrite } from './database/write-lock'
import type { JsonlFileInfo } from './sweep-cache'
import { rewriteRows } from './sweep-store'
import { sweepTokenFromSlug } from './sweep-token-roster'

export interface SessionAttribution {
  tokenId: string | null
  userName: string | null
}

interface StoredOwner {
  token_id: string | null
  user_name: string | null
}

// Never overwrites a row: the live watcher may have stored the session first.
const SQL_ENSURE_SESSION_TOKEN = `
  INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted)
  VALUES (?, ?, ?, ?, 0)
  ON CONFLICT (session_id) DO NOTHING
`

// Old rows have token_id = '' although the folder names the token.
const SQL_HEAL_SESSION_TOKEN = `
  UPDATE session_tokens SET token_id = ? WHERE session_id = ? AND (token_id IS NULL OR token_id = '')
`

// Touches only rows it changes. DuckDB writes a new version of every row an
// UPDATE matches, even with equal values, and frees them only at a CHECKPOINT:
// an unconditional update on every sweep once grew the database to 1.7 GB.
export const SQL_APPLY_TOKEN_AND_SUBAGENT = `
  UPDATE jsonl_events
  SET token_id = CASE WHEN token_id IS NULL OR token_id = '' THEN COALESCE(NULLIF($1, ''), token_id) ELSE token_id END,
      user_name = CASE WHEN user_name IS NULL OR user_name = '' THEN COALESCE(NULLIF($2, ''), user_name) ELSE user_name END,
      is_subagent = $3,
      parent_session_id = COALESCE(parent_session_id, $4)
  WHERE session_id = $5
    AND (
      -- An unknown (NULL or empty) owner must not select the same rows again on
      -- every sweep.
      ((token_id IS NULL OR token_id = '') AND NULLIF($1, '') IS NOT NULL)
      OR ((user_name IS NULL OR user_name = '') AND NULLIF($2, '') IS NOT NULL)
      OR is_subagent IS DISTINCT FROM $3
      OR (parent_session_id IS NULL AND $4 IS NOT NULL)
    )
`

export class SessionOwnership {
  private readonly named: ReturnType<typeof sweepTokenFromSlug>

  constructor(
    private readonly db: DuckDBConnection,
    private readonly sessionId: string,
    private readonly info: JsonlFileInfo,
    tokens: Parameters<typeof sweepTokenFromSlug>[0],
  ) {
    const chatDir = path.dirname(info.path)
    this.named = sweepTokenFromSlug(tokens, path.basename(info.isSubagent ? path.resolve(chatDir, '../..') : chatDir))
  }

  /** The owner, stored on first sight of a chat. A subagent has no row of its
   *  own: it is not a session a person opened. */
  async resolve(): Promise<SessionAttribution> {
    const stored = await this.stored()
    if (this.named && !this.info.isSubagent && !stored?.token_id) await this.store(this.named, !!stored)
    return this.attribution(stored)
  }

  /** As `session_tokens` says now: the live watcher can store the session
   *  while its transcript is read. */
  async current(): Promise<SessionAttribution> {
    return this.attribution(await this.stored())
  }

  /** The attribution as one value, to tell whether it changed. */
  key({ tokenId, userName }: SessionAttribution): string {
    return JSON.stringify([tokenId, userName, this.subagentFlag, this.info.parentSessionId])
  }

  async apply({ tokenId, userName }: SessionAttribution): Promise<void> {
    await rewriteRows(this.db, this.sessionId, SQL_APPLY_TOKEN_AND_SUBAGENT, [
      tokenId,
      userName,
      this.subagentFlag,
      this.info.parentSessionId,
      this.sessionId,
    ])
  }

  private get subagentFlag(): number {
    return this.info.isSubagent ? 1 : 0
  }

  private async stored(): Promise<StoredOwner | undefined> {
    const sql = 'SELECT token_id, user_name FROM session_tokens WHERE session_id = ?'
    return ((await this.db.runAndReadAll(sql, [this.sessionId])).getRowObjects() as unknown as StoredOwner[])[0]
  }

  /** The folder names the token for certain; the user's name can have been
   *  changed in the stored row. */
  private attribution(stored: StoredOwner | undefined): SessionAttribution {
    return {
      tokenId: this.named?.tokenId ?? (stored?.token_id || null),
      userName: stored?.user_name || (this.named?.userName ?? null),
    }
  }

  private async store({ tokenId, userName }: { tokenId: string; userName: string }, exists: boolean): Promise<void> {
    if (exists) await withStatsWrite(() => this.db.run(SQL_HEAL_SESSION_TOKEN, [tokenId, this.sessionId]))
    // Commits the session, the owner's totals and the rollup mark together.
    else
      await writeSessionToken(this.db, this.sessionId, () =>
        this.db.run(SQL_ENSURE_SESSION_TOKEN, [this.sessionId, tokenId, userName, new Date().toISOString()]),
      )
  }
}
