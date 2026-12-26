import type { DuckDBConnection } from '@duckdb/node-api'
import type { ConversationCostTotals } from '@kamin/bridge-contracts/conversation-cost'
import { withStatsWrite } from './write-lock'

interface Owner {
  cliConversationId: string | null
  tokenId: string
}

export interface SummaryStore {
  read(): Promise<ConversationCostTotals | null>
  save(totals: ConversationCostTotals, end: number): Promise<void>
}

// The conversation journal is common to its engine segments. Store only the
// completed aggregate and its byte watermark. Never cache prompts, tool inputs
// or journal paths. A restored snapshot is provisional until the watcher has
// validated the current journal, including replacement or truncation.
export function summaryStore(owner: Owner, connect: () => Promise<DuckDBConnection>): SummaryStore {
  return {
    async read() {
      const { cliConversationId: id, tokenId } = owner
      if (!id || !tokenId) return null
      const db = await connect()
      const rows = await db.runAndReadAll(
        'SELECT chat_summary FROM session_tokens WHERE session_id = ? AND token_id = ? AND deleted = 0',
        [id, tokenId],
      )
      const raw = rows.getRowObjects()[0]?.chat_summary
      if (!raw || typeof raw !== 'string' || id !== owner.cliConversationId || tokenId !== owner.tokenId) return null
      const { version, end, totals } = JSON.parse(raw)
      if (version !== 1 || !Number.isSafeInteger(end) || end < 0 || !totals?.statistics) return null
      const { statistics } = totals
      if (!Array.isArray(statistics.engines)) return null
      return { ...totals, statistics: { ...statistics, updating: true } }
    },
    async save(totals, end) {
      const { cliConversationId: id, tokenId } = owner
      if (!id || !tokenId || !totals.statistics || totals.statistics.updating) return
      const db = await connect()
      await withStatsWrite(async () => {
        if (id !== owner.cliConversationId || tokenId !== owner.tokenId) return
        await db.run(
          'UPDATE session_tokens SET chat_summary = ? WHERE session_id = ? AND token_id = ? AND deleted = 0',
          [JSON.stringify({ version: 1, end, totals }), id, tokenId],
        )
      })
    },
  }
}
