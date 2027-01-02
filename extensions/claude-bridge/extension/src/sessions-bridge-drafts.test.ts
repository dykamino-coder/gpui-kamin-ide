import { cfg, draft, handlers, settle, startProgram, type } from './draft-starts.test-support'
import { k } from './fake-program.test-support'
import { expect, it, vi } from 'vitest'
import { typedCommands } from './typed-commands'

// A draft belongs to its chat, not to the tab that showed it. KaminIDE gives
// every tab a new id at each start, so a draft filed under the tab id was gone
// after a restart although the chat (its session in the strip) came back.

function start() {
  const { tm, host, bridge } = startProgram()
  typedCommands(host, bridge)
  return tm
}

it('a draft comes back with its chat after KaminIDE starts again, although the tab id is new', async () => {
  const before = start().getActiveTabId()!
  await type(before, 'half a thought')
  const tm = start()
  const after = tm.getActiveTabId()!
  expect(after).not.toBe(before)
  expect(draft(after)).toBe('half a thought')
})

it('the rows that wait for the first switch to a chat come with its draft', async () => {
  const tm = start()
  k.active = k.sessions[1]
  k.activeListener?.(k.active)
  await type(tm.getActiveTabId()!, 'waits for me')
  await settle()
  k.sessions[1].metadata.bridge = { conversationId: 'conversation-b' }
  k.active = k.sessions[0]
  vi.useFakeTimers()
  try {
    const published = vi.fn()
    const next = startProgram({ published }).tm
    await vi.advanceTimersByTimeAsync(20_000)
    const waiting = next.listTabs().find(tab => tab.id !== next.getActiveTabId())!.id
    expect(published).toHaveBeenCalledWith(waiting, expect.objectContaining({ value: { text: 'waits for me', attachments: [] } }))
  } finally { vi.useRealTimers() }
})

it('a draft typed before the chat had its session moves with it, and survives the next start', async () => {
  const tm = start()
  const created = tm.createTab({ ...cfg })
  await type(created, 'typed at once')
  await settle()
  const owner = k.sessions.find((s) => !['native-a', 'native-b'].includes(s.id))!
  expect(draft(created)).toBe('typed at once')
  k.active = owner
  expect(draft(start().getActiveTabId()!)).toBe('typed at once')
})

it('closing a tab keeps the draft of a chat still in the strip; deleting the chat drops it', async () => {
  let tm = start()
  await type(tm.getActiveTabId()!, 'kept')
  k.active = k.sessions[1]
  k.activeListener?.(k.active)
  await type(tm.getActiveTabId()!, 'other chat')
  // The first chat's tab closes; its session stays in the strip.
  const first = tm.listTabs().find((tab) => draft(tab.id) === 'kept')!.id
  tm.closeTab(first)
  await settle()
  k.active = k.sessions[0]
  tm = start()
  expect(draft(tm.getActiveTabId()!)).toBe('kept')
  // The chat is deleted: its draft goes with it.
  const removed = k.sessions.splice(0, 1)
  k.sessionsListener?.({ added: [], removed, changed: [] })
  await settle()
  k.sessions.unshift({ ...removed[0], metadata: {} })
  k.active = k.sessions[0]
  expect(draft(start().getActiveTabId()!)).toBe('')
})

it('deleting a project never switches to another chat being deleted', async () => {
  const tm = start()
  k.active = k.sessions[1]
  k.activeListener?.(k.active)
  await settle()
  expect(tm.listTabs()).toHaveLength(2)
  const switched = vi.spyOn(tm, 'switchTab')
  k.active = undefined
  k.sessionsListener?.({ added: [], removed: k.sessions.splice(0).reverse(), changed: [] })
  expect(switched).not.toHaveBeenCalled()
  expect(tm.getActiveTabId()).toBeNull()
  expect(tm.listTabs()).toHaveLength(0)
})

it('ends working and idle sessions once and retains both drafts without switching through the batch', async () => {
  const tm = start()
  const ids = [tm.getActiveTabId()!]
  await type(ids[0], 'first draft')
  k.active = k.sessions[1]
  k.activeListener?.(k.active)
  ids.push(tm.getActiveTabId()!)
  await type(ids[1], 'second draft')
  await settle()
  const clients = ids.map(id => tm.getTab(id)!.connection)
  const switched = vi.spyOn(tm, 'switchTab')
  k.sessions[1].metadata = { bridgeWorking: true, bridgeAsks: true }
  for (const row of k.sessions) row.open = false
  k.active = undefined
  k.sessionsListener?.({ added: [], removed: [], changed: [...k.sessions].reverse() })
  expect(switched).not.toHaveBeenCalled()
  expect(tm.getActiveTabId()).toBeNull()
  expect(tm.listTabs()).toHaveLength(0)
  for (const client of clients) {
    expect(client.dispose).toHaveBeenCalledExactlyOnceWith({ endSession: true })
  }
  await settle()
  for (const [i, row] of k.sessions.entries()) {
    row.open = true
    k.active = row
    k.activeListener?.(row)
    expect(draft(tm.getActiveTabId()!)).toBe(i ? 'second draft' : 'first draft')
  }
})

it('returns late letters once to a closed session without opening a tab', async () => {
  const tm = start()
  const row = k.sessions[0]
  row.open = false
  k.active = k.sessions[1]
  k.sessionsListener?.({ added: [], removed: [], changed: [row] })
  k.activeListener?.(k.active)
  const keep = handlers.get('claude-bridge.keepTyped')!
  expect(await keep(row.id, 'receipt-1', 'my sentence')).toBe(true)
  expect(await keep(row.id, 'receipt-1', 'my sentence')).toBe(true)
  expect(await keep('deleted', 'receipt-2', 'other words', 'recipient')).toBe('missing')
  await settle()
  expect(tm.listTabs()).toHaveLength(1)
  expect(draft(tm.getActiveTabId()!)).toBe('')
  row.open = true
  k.active = row
  k.activeListener?.(row)
  await settle()
  expect(draft(tm.getActiveTabId()!)).toBe('my sentence')
})
