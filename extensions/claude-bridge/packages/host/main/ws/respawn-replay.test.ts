import { describe, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'

function child() {
  const send = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic.invalid', token: 'synthetic' },
    { isDestroyed: () => false, webContents: { send } } as any, 'stable-tab', 'stable-conversation')
  return { manager, send, internal: manager as any }
}
it('catches up a muted stream once without replaying unchanged history', () => {
  const { manager, internal, send } = child()
  try {
    internal.session.dispatchMessage({ type: 'session:created', sessionId: 'live', engine: 'claude' })
    manager.setRendererMuted(false)
    manager.setRendererMuted(true)
    send.mockClear()
    const entry = { __streaming: true, message: { id: 'answer', content: [{ type: 'text', text: 'first' }] } }
    internal.session.dispatchMessage({ type: 'streaming:entry', sessionId: 'live', entry })
    internal.session.dispatchMessage({ type: 'streaming:delta', sessionId: 'live', msgId: 'answer',
      blockIdx: 0, kind: 'text', appendText: '-last' })
    expect(send).not.toHaveBeenCalled()
    manager.setRendererMuted(false)
    manager.setRendererMuted(true)
    manager.setRendererMuted(false)
    expect(send.mock.calls).toEqual([['streaming-entry', 'stable-tab', entry]])
    expect(entry.message.content[0].text).toBe('first-last')
  } finally { manager.dispose() }
})

it.each([false, true])('lets bookkeeping records go before the visible dialog, newest first %s', newestFirst => {
  const { manager, internal } = child()
  const rows = [
    { type: 'user', _pos: 10, uuid: 'question' },
    { type: 'assistant', _pos: 20, uuid: 'answer' },
  ]
  const noise = Array.from({ length: 21000 }, (_, i) => ({ type: 'api-request', _pos: 30 + i }))
  const push = (entries: unknown[]) => internal.session.dispatchMessage({ type: 'jsonl:entries', entries, replay: true })
  try {
    manager.setRendererMuted(true)
    if (newestFirst) push(noise)
    push(rows)
    if (!newestFirst) push(noise)
    push(noise.slice(0, 1100))
    expect(manager.getViewSnapshot().entries).toEqual(rows)
    expect(internal.session.history.cachedJsonlEntries.filter((row: { type: string }) => row.type !== 'api-request')).toEqual(rows)
    expect(internal.session.history.cachedJsonlEntries).toHaveLength(20000)
    push(rows)
    push([{ type: 'user', uuid: 'live' }])
    const to = vi.fn()
    manager.replayJsonlToRenderer({ to })
    const replay = to.mock.calls.filter(([channel]) => channel === 'jsonl-entries').flatMap(call => call[2])
    expect(replay.map(row => row.uuid)).toEqual(['question', 'answer', 'live'])
    expect(manager.getChatEntries(1)).toEqual([replay.at(-1)])
    internal.session.dispatchMessage({ type: 'jsonl:status', status: 'watching', compacted: true })
    expect(manager.getViewSnapshot().entries).toEqual([])
  } finally { manager.dispose() }
})

it.each([true, false])('counts a live row and its file replay once, live first %s', liveFirst => {
  const { manager, internal } = child()
  const live = { type: 'user', uuid: 'sent' }
  const page = [{ ...live, _pos: 1 }, { type: 'assistant', uuid: 'reply', _pos: 2 }]
  const push = (entries: unknown[], replay: boolean) => internal.session.dispatchMessage({ type: 'jsonl:entries', entries, replay })
  try {
    manager.setRendererMuted(true)
    if (liveFirst) push([live], false)
    push(page, true)
    if (!liveFirst) push([live], false)
    expect(manager.getChatEntries(1)).toEqual(page.slice(-1))
    expect(manager.getViewSnapshot(2).entries).toEqual(page)
    expect(manager.getChatEntries()).toEqual(page)
    expect(internal.session.history.cachedJsonlEntries).toHaveLength(3)
  } finally { manager.dispose() }
})

it('names the same history in live status and snapshots until the file or conversation changes', () => {
  const { manager, internal, send } = child()
  try {
    const id = () => manager.getViewSnapshot().status.historyId
    const first = id()
    expect(first).toBeTruthy()
    internal.session.dispatchMessage({ type: 'jsonl:status', status: 'watching', replayComplete: true })
    expect(send.mock.calls.at(-1)?.[2].historyId).toBe(first)
    expect(id()).toBe(first)
    internal.session.dispatchMessage({ type: 'jsonl:status', status: 'watching', compacted: true })
    const second = id()
    expect(second).not.toBe(first)
    internal.session.history.resetForNewConversation()
    expect(id()).not.toBe(second)
  } finally { manager.dispose() }
})

describe('BR-04 replay from a replacement child', () => {
  it.each([
    { generation: 1, cached: false, cursorExpected: true, tool: 'Read' },
    { generation: 1, cached: false, cursorExpected: false, file: 'receipt' },
    { generation: 1, cached: false, cursorExpected: true, file: 'original' },
    { generation: 1, cached: false, cursorExpected: false, tool: 'Agent' },
    { generation: 1, cached: false, cursorExpected: false, tool: 'TeamCreate' },
    { generation: 1, cached: true, cursorExpected: true, tool: 'Agent' },
    { generation: 2, cached: false, cursorExpected: false },
    { generation: 2, cached: true, cursorExpected: true },
  ])('seeds replacement-child history before using incremental resume: %j', async ({ generation, cached, cursorExpected, tool, file }) => {
    const { manager, internal } = child()
    const cursor = { head: 'synthetic-head', pos: 100 }
    vi.spyOn(internal.session.history, 'getMirrorCursor').mockResolvedValue(cursor)
    internal.session.ports = { ...internal.session.ports, respawned: generation > 1 }
    const readTail = vi.fn(async () => file
      ? [{ type: 'user', sentAsFile: file === 'original', message: { content: '<!-- bridge-message-file:' + 'f'.repeat(64) + ' -->' } }]
      : [{ type: 'assistant', message: { content: [{ type: 'tool_use', name: tool }] } }])
    internal.session.history.mirror = { readTail }
    if (cached) internal.session.history.cachedJsonlEntries = [{ type: 'assistant', uuid: 'known' }]
    const socket = { readyState: 1 }
    internal.session.link.adopt(socket)
    const send = vi.spyOn(internal.session.core, 'sendRaw').mockImplementation(() => {})
    try {
      await internal.session.start.begin(socket)
      expect(send.mock.calls[0]?.[0]).toMatchObject({ type: 'session:resume', history: { mode: 'paged' } })
      expect((send.mock.calls[0]?.[0] as any).history.cursor).toEqual(cursorExpected ? cursor : undefined)
      expect((send.mock.calls[0]?.[0] as any).history.pageProof).toEqual(!cursorExpected && generation === 1 ? cursor : undefined)
      if (cached || generation > 1) expect(readTail).not.toHaveBeenCalled()
    } finally {
      internal.session.link.adopt(null)
      internal.session.history.mirror = undefined
      manager.dispose()
    }
  })

  it.each(['disconnected', 'connecting', 'connected', 'authenticated'])('does not publish an invented empty Agents snapshot while %s', status => {
    const { manager, internal, send } = child()
    internal.session.connection.state = { status }
    manager.replayJsonlToRenderer()
    const statuses = send.mock.calls.filter(([channel]) => channel === 'jsonl-status').map(([, , s]) => s)
    expect(statuses.filter((s) => 'replayComplete' in s)).toEqual([])
    manager.dispose()
  })

  it('tells the viewer that an offline chat keeps its history on the server', () => {
    // A restored chat with a conversation stays offline until the user acts.
    // Nothing arrives by itself, and silence ended in a Retry that cannot work.
    const { manager, internal, send } = child()
    internal.session.connection.state = { status: 'disconnected' }
    manager.replayJsonlToRenderer()
    expect(send.mock.calls).toEqual([['jsonl-status', 'stable-tab', { status: 'offline', historyOffline: true }]])
    manager.dispose()
  })

  it.each(['connecting', 'connected', 'authenticated'])('waits for the server while %s', status => {
    const { manager, internal, send } = child()
    internal.session.connection.state = { status }
    manager.replayJsonlToRenderer()
    expect(send.mock.calls.filter(([channel]) => channel === 'jsonl-status')).toEqual([])
    manager.dispose()
  })

  // The browser's page asks for this window. It was told "complete" with no row
  // while the chat still connected, and showed an empty conversation until the rows came.
  it.each([
    { status: 'connecting', said: { status: 'watching', replayComplete: false } },
    { status: 'connected', said: { status: 'watching', replayComplete: false } },
    { status: 'authenticated', said: { status: 'watching', replayComplete: false } },
    { status: 'disconnected', said: { status: 'offline', historyOffline: true } },
  ])('the window of a chat whose history is on the server does not end it while $status', ({ status, said }) => {
    const { manager, internal } = child()
    internal.session.connection.state = { status }
    expect(manager.getViewSnapshot()).toMatchObject({ entries: [], status: said })
    manager.dispose()
  })

  it('does not contradict a chat the local mirror has already painted', () => {
    const { manager, internal, send } = child()
    internal.session.connection.state = { status: 'disconnected' }
    manager.replayJsonlToRenderer({ mirrorPainted: true })
    expect(send.mock.calls.filter(([channel]) => channel === 'jsonl-status')).toEqual([])
    manager.dispose()
  })

  it('does not publish an empty completion over first-turn streaming input', () => {
    const { manager, internal, send } = child()
    internal.session.identity.conversationId = null
    internal.session.connection.state = { status: 'authenticated' }
    internal.session.history.streams.set({ __streaming: true, message: { id: 'one' } }, false)
    manager.replayJsonlToRenderer()
    expect(send.mock.calls.map(([channel]) => channel)).toEqual(['streaming-entry'])
    expect(manager.getViewSnapshot().status.replayComplete).toBe(false)
    manager.dispose()
  })

  it.each(['disconnected', 'connecting', 'connected', 'authenticated'])('completes the replay of a chat that never had a message while %s', status => {
    // A restored chat with no conversation stays offline until the user types.
    // Silence here left the viewer to give up and show "History not loaded".
    const send = vi.fn()
    const manager = new ConnectionManager({ serverUrl: 'ws://synthetic.invalid', token: 'synthetic' },
      { isDestroyed: () => false, webContents: { send } } as any, 'empty-tab')
    ;(manager as any).session.connection.state = { status }
    expect.soft(manager.getViewSnapshot().status.replayComplete).toBe(true)
    manager.replayJsonlToRenderer()
    expect(send.mock.calls).toEqual([['jsonl-status', 'empty-tab', { status: 'watching', replayComplete: true }]])
    manager.dispose()
  })

  it('replays new-child authoritative Agent rows before completion, including a genuinely empty history', () => {
    const { manager, internal, send } = child()
    const rows = ['one', 'two'].map(name => ({ type: 'assistant', uuid: name,
      message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Agent', id: name, input: { name } }] } }))
    internal.session.dispatchMessage({ type: 'jsonl:entries', entries: rows, replay: true })
    internal.session.history.batcher.flushMain()
    send.mockClear()
    internal.session.history.cachedJsonlStatus = { status: 'watching', replayComplete: true }
    manager.replayJsonlToRenderer()
    expect(send.mock.calls).toEqual([
      ['jsonl-status', 'stable-tab', { status: 'watching', replayComplete: false }],
      ['jsonl-entries', 'stable-tab', rows],
      ['jsonl-status', 'stable-tab', { status: 'watching', replayComplete: true, historyId: manager.getViewSnapshot().status.historyId }],
    ])
    send.mockClear()
    internal.session.dispatchMessage({ type: 'jsonl:status', status: 'watching', compacted: true, replayComplete: true })
    send.mockClear()
    manager.replayJsonlToRenderer()
    expect(send.mock.calls.at(-1)).toEqual(['jsonl-status', 'stable-tab', { status: 'watching', replayComplete: true, historyId: manager.getViewSnapshot().status.historyId }])
    manager.dispose()
  })
})

it('replays the bounded agent tail before completing the snapshot', () => {
  const { manager, internal, send } = child()
  const rows = Array.from({ length: 800 }, (_, uuid) => ({ uuid: String(uuid) }))
  internal.session.history.cachedJsonlStatus = { status: 'watching', replayComplete: true }
  internal.session.history.cachedSubagentEntries.push('a', 'reader', 'a', rows)
  manager.replayJsonlToRenderer()
  const frames = send.mock.calls.filter(([name]) => name === 'jsonl-subagent-entries')
  expect(frames.map(frame => frame[3].length)).toEqual([150, 150, 150, 150])
  expect(frames.flatMap(frame => frame[3])).toEqual(rows.slice(-600))
  const last = send.mock.calls.map(([name, , status]) => name === 'jsonl-status' && status.replayComplete).lastIndexOf(true)
  expect(last).toBeGreaterThan(send.mock.calls.indexOf(frames.at(-1)!))
  manager.dispose()
})
