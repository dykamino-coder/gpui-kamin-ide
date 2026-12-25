import { DuckDBInstance } from '@duckdb/node-api'
import { expect, it } from 'vitest'
import { initSchema } from './schema'
import { summaryStore } from './chat-summary'

it('keeps only the matching owner’s summary, marks restored data and ignores deleted chats', async () => {
  const instance = await DuckDBInstance.create(':memory:')
  const db = await instance.connect()
  try {
    await initSchema(db)
    await db.run("INSERT INTO session_tokens(session_id,token_id,created_at) VALUES ('chat','owner','2026-01-01')")
    const store = (tokenId: string) => summaryStore({ cliConversationId: 'chat', tokenId }, async () => db)
    const totals = {
      cost: 1,
      engineCosts: [],
      statistics: {
        userMessages: 3,
        assistantMessages: 1,
        tokens: null,
        toolCalls: 3,
        compactions: 0,
        engines: ['codex'],
      },
    }
    await store('owner').save(totals, 100)
    await store('other').save({ ...totals, cost: 5 }, 200)
    expect(await store('other').read()).toBeNull()
    expect(await store('owner').read()).toEqual({ ...totals, statistics: { ...totals.statistics, updating: true } })
    await db.run("UPDATE session_tokens SET deleted=1 WHERE session_id='chat'")
    expect(await store('owner').read()).toBeNull()
  } finally {
    db.closeSync()
    instance.closeSync()
  }
})
