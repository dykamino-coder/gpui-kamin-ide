// Refresh the small token roster without expiring unchanged transcript signatures.
import type { DuckDBConnection } from '@duckdb/node-api'

type Token = { id: string; name: string }
let snapshot = { version: 0, tokens: [] as Token[] }
let signature = ''
let checkedAt = -Infinity
let pending: Promise<typeof snapshot> | undefined

export async function readSweepTokenRoster(db: DuckDBConnection): Promise<typeof snapshot> {
  if (pending) return pending
  const age = Date.now() - checkedAt
  if (age >= 0 && age < 30_000) return snapshot
  pending = (async () => {
    const tokens = (await db.runAndReadAll('SELECT id, name FROM api_tokens ORDER BY id')).getRowObjects() as Token[]
    const next = JSON.stringify(tokens)
    if (next !== signature) {
      signature = next
      snapshot = { version: snapshot.version + 1, tokens }
    }
    checkedAt = Date.now()
    return snapshot
  })()
  try {
    return await pending
  } finally {
    pending = undefined
  }
}

export function sweepTokenFromSlug(
  tokens: readonly Token[],
  slug: string,
): { tokenId: string; userName: string } | null {
  // UUIDs survive slugification, including truncated project names.
  const token = tokens.find(({ id }) => slug.includes(id))
  return token ? { tokenId: token.id, userName: token.name } : null
}
