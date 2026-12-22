import type { DuckDBConnection } from '@duckdb/node-api'
import { withStatsWrite } from './write-lock'

export interface PagedIndexStore {
  valid(): boolean
  read(): Promise<Uint8Array | undefined>
  write(bytes: Buffer): Promise<void>
}

/** Bind the work to one discovered transcript. A late compression or database
 * result must never be attached to the next conversation of the same PTY. */
export function pagedIndexStore(
  owner: { cliConversationId: string | null; tokenId: string },
  connect: () => Promise<DuckDBConnection>,
): PagedIndexStore {
  const { cliConversationId: id, tokenId } = owner
  const valid = () => !!id && !!tokenId && id === owner.cliConversationId && tokenId === owner.tokenId
  return {
    valid,
    async read() {
      if (!valid()) return
      const db = await connect()
      const rows = await db.runAndReadAll(
        'SELECT paged_index FROM session_tokens WHERE session_id = ? AND token_id = ? AND deleted = 0',
        [id, tokenId],
      )
      const blob = rows.getRowObjects()[0]?.paged_index
      return valid() && blob && typeof blob === 'object' && 'bytes' in blob ? blob.bytes : undefined
    },
    async write(bytes) {
      if (!valid()) return
      const db = await connect()
      const { blobValue } = await import('@duckdb/node-api')
      await withStatsWrite(async () => {
        if (!valid()) return
        await db.run(
          'UPDATE session_tokens SET paged_index = ? WHERE session_id = ? AND token_id = ? AND deleted = 0',
          [blobValue(bytes), id, tokenId],
        )
      })
    },
  }
}
