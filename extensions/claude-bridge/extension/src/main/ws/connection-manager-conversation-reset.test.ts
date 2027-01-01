// Whoever left a conversation is told so: its finished messages go with it.
// O4: a successful new-conversation reset drops the old transcript at once:
// the mirror, the pending batch, the pages and the segment index, before any
// early return, with no reconnect. A not-found resume keeps all of it.
import { describe, expect, it, vi } from 'vitest'
import { manager } from './connection-test-manager'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('@kamin/bridge-host/main/mcp/tools/shell-prewarm', () => ({ prewarmShellTools: vi.fn() }))

const engines = ['claude', 'codex', 'antigravity'] as const

function seeded(engine: (typeof engines)[number]) {
  vi.useFakeTimers()
  const { m, internal } = manager({ engine } as never)
  const send = internal.session.window.webContents.send as ReturnType<typeof vi.fn>
  const old = [
    { type: 'user', uuid: `${engine}-old-1`, _pos: 0, _posEnd: 10, message: { content: 'old question' } },
    { type: 'assistant', uuid: `${engine}-old-2`, _pos: 10, _posEnd: 20, message: { content: 'old answer' } },
  ]
  internal.session.history.pushJsonlCache(old)
  internal.session.history.lastSegmentIndex = { boundaries: [{ ts: '2026-01-01' }], counts: [2] }
  internal.session.history.batcher.queueMain([{ type: 'assistant', uuid: `${engine}-late`, _pos: 20, _posEnd: 30 }])
  const close = vi.fn(async () => {})
  internal.session.history.mirror = { close }
  internal.session.history.mirrorHead = 'old-head'
  send.mockClear()
  return { m, internal, send, close }
}

const entriesSent = (send: ReturnType<typeof vi.fn>) =>
  send.mock.calls.filter(([channel]) => channel === 'jsonl-entries').flatMap(([, , entries]) => entries as unknown[])

describe.each(engines)('%s: conversation reset', (engine) => {
  it.each([
    ['started-new', { left: true }],
    ['changed', { left: true }],
    ['continued', {}],
  ] as const)('%s empties the view at once and a flushed old batch stays empty', (kind, left) => {
    const { m, internal, send, close } = seeded(engine)
    internal.session.core.host.conversationReset(kind)
    expect(m.getChatEntries()).toEqual([])
    expect(internal.session.history.getViewSnapshot().entries).toEqual([])
    expect(internal.session.history.lastSegmentIndex).toBeNull()
    expect(close).toHaveBeenCalledOnce()
    expect(internal.session.history.mirror).toBeNull()
    expect(send).toHaveBeenCalledWith('jsonl-status', 'tab', { status: 'searching', compacted: true, ...left })
    internal.session.history.batcher.flushMain()
    vi.runAllTimers()
    expect(entriesSent(send)).toEqual([])
    expect(m.getChatEntries()).toEqual([])
    vi.useRealTimers()
  })

  it('not-found keeps the stored transcript and its index', () => {
    const { m, internal } = seeded(engine)
    internal.session.core.host.conversationReset('not-found')
    expect(m.getChatEntries()).toHaveLength(2)
    expect(internal.session.history.lastSegmentIndex).not.toBeNull()
    vi.useRealTimers()
  })
})
