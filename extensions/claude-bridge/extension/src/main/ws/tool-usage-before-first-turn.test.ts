// A chat nobody has written to yet has no journal, so no index ever arrives for
// it. The Tools panel said "Loading tool history…" for as long as it was open.
import { expect, it, vi } from 'vitest'
import { ChatHistoryStore, type HistoryHost } from '@kamin/bridge-client/host/chat-history-store'

function store(conversationId: string | null) {
  const send = vi.fn()
  const window = { isDestroyed: () => false, webContents: { send } }
  const history = new ChatHistoryStore({
    port: { window: () => window, tabId: () => 'tab' },
    state: () => ({ status: 'authenticated' }), conversationId: () => conversationId,
  } as unknown as HistoryHost)
  return { history, answer: () => { send.mockClear(); history.loadBoundaries(); return send.mock.calls[0] } }
}

it('says that a chat before its first message has no tool calls', () => {
  expect(store(null).answer()).toEqual(['jsonl:boundaries-result', 'tab', { boundaries: [], counts: [], toolUsage: [] }])
})

it('leaves the calls unknown while the history of a known conversation is on its way', () => {
  expect(store('conversation').answer()?.[2]).toEqual({ boundaries: [], counts: [] })
})

it('leaves the calls unknown once the first message has rows and no index yet', () => {
  const { history, answer } = store(null)
  history.cachedJsonlEntries.push({ type: 'user' } as never)
  expect(answer()?.[2]).toEqual({ boundaries: [], counts: [] })
})