// API retry errors a CLI prints in its console, for the dashboard's error
// chart. They show there well before any JSONL entry.
import type { PtySession } from '../types/pty'
import { API_ERROR_FATAL_RE, API_ERROR_RE, ERROR_DEDUPE_MS, recentErrorKey } from './session-output-patterns'

export function recordConsoleApiErrors(session: PtySession, data: string): void {
  if (!data.includes('anthropic.com')) return
  const plain = data.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
  const recordError = (
    errorType: string,
    url: string,
    retryMs: number,
    attempt: number,
    maxAttempts: number,
    raw: string,
  ): void => {
    const dedupeKey = `${errorType}|${url}|${attempt}|${session.id}`
    const now = Date.now()
    const last = recentErrorKey.get(dedupeKey) ?? 0
    if (now - last < ERROR_DEDUPE_MS) return
    recentErrorKey.set(dedupeKey, now)
    if (recentErrorKey.size > 1000) {
      const oldest = recentErrorKey.keys().next().value
      if (oldest) recentErrorKey.delete(oldest)
    }
    const ts = new Date().toISOString()
    const userName = session.userName
    const sessionId = session.cliConversationId
    void (async () => {
      try {
        const db = await (await import('../stats/database/lifecycle')).getDb()
        await db.run(
          `INSERT INTO api_errors (timestamp, session_id, user_name, error_type, url, attempt, max_attempts, retry_ms, raw)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [ts, sessionId, userName, errorType, url, attempt, maxAttempts, retryMs, raw],
        )
      } catch {
        /* best-effort */
      }
    })()
  }

  let m: RegExpExecArray | null
  const re = new RegExp(API_ERROR_RE.source, 'g')
  while ((m = re.exec(plain)) !== null) {
    recordError(m[1] ?? 'Unknown', m[2] ?? '', Number(m[3] ?? 0), Number(m[4] ?? 0), Number(m[5] ?? 0), m[0] ?? '')
  }
  // Fatal (non-retryable) errors — single occurrence, no retry counter.
  const reFatal = new RegExp(API_ERROR_FATAL_RE.source, 'g')
  while ((m = reFatal.exec(plain)) !== null) {
    recordError(m[1] ?? 'Unknown', m[2] ?? '', 0, 0, 0, m[0] ?? '')
  }
}
