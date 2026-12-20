import { createHash } from 'node:crypto'

/** Persisted Bridge sync directory and API namespace. The bearer is checked separately. */
export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 16)
}
