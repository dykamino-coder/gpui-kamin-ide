import type { CodexHost } from './codex-host'

export interface HistoryTurn {
  id: string
  status?: string
  items?: Array<{ type: string; id: string; clientId?: string; content?: Array<{ type: string; text?: string }> }>
}

export interface HistoryPage {
  data: HistoryTurn[]
  nextCursor?: string | null
}

type Rpc = CodexHost['rpc']

/** Bounded, newest-first history. No transcript-sized thread/read response. */
export function threadTurns(rpc: Rpc, threadId: string, cursor?: string): Promise<HistoryPage> {
  return rpc.request('thread/turns/list', {
    threadId,
    limit: 20,
    sortDirection: 'desc',
    itemsView: 'summary',
    ...(cursor ? { cursor } : {}),
  })
}

/** One turn with its first item. */
export async function threadTurn(rpc: Rpc, threadId: string, turnId: string): Promise<HistoryTurn> {
  const result = await rpc.request<{ data: Array<{ item: NonNullable<HistoryTurn['items']>[number] }> }>(
    'thread/items/list',
    { threadId, turnId, sortDirection: 'asc', limit: 1 },
  )
  return { id: turnId, items: result.data.map((row) => row.item) }
}

/** A transport error is ambiguous and must never be reported as a refusal. */
export async function revertThread(rpc: Rpc, threadId: string, beforeTurnId: string): Promise<void> {
  const response = await rpc.request<{ thread: { id: string } }>('thread/revert', { threadId, beforeTurnId })
  if (response.thread.id !== threadId) throw new Error('Revert returned a different conversation.')
}
