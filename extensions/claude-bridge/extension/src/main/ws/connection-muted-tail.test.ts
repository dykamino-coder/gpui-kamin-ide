import { describe, expect, it, vi } from 'vitest'
import { manager } from './connection-test-manager'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))

const answer = (uuid: string) => ({
  type: 'assistant', uuid, message: { id: uuid, content: [{ type: 'text', text: uuid }] },
})

function hidden() {
  const { m, internal } = manager({})
  const { session } = internal
  const send = session.window.webContents.send
  const rows = (entries: unknown[], replay = false) =>
    session.dispatchMessage({ type: 'jsonl:entries', entries, replay })
  m.setRendererMuted(false)
  session.history.pushJsonlCache(Array.from({ length: 5000 }, (_, i) => answer(String(i))))
  session.history.setStatus({ status: 'watching', replayComplete: true })
  m.setRendererMuted(true)
  send.mockClear()
  const show = () => {
    m.setRendererMuted(false)
    session.history.batcher.flushMain()
    return send.mock.calls.filter(([channel]: string[]) => channel === 'jsonl-entries')
      .flatMap((args: unknown[]) => args[2])
  }
  return { m, session, send, rows, show }
}

describe('a shown chat returns after live messages', () => {
  it('delivers only the new messages, in order and before pending stream text', () => {
    const { m, session, send, rows, show } = hidden()
    rows([answer('one')])
    m.setRendererMuted(true)
    rows([answer('two')])
    session.history.streams.set({ ...answer('stream'), __streaming: true }, true)
    expect(send).not.toHaveBeenCalled()
    expect(show()).toEqual([answer('one'), answer('two')])
    expect(send.mock.calls.map(([name]: string[]) => name)).toEqual(['jsonl-entries', 'streaming-entry'])
    send.mockClear()
    expect(show()).toEqual([])
    m.replayJsonlToRenderer({ to: send })
    expect(send.mock.calls[0][0]).toBe('jsonl-status')
  })

  it.each(['duplicate', 'agent', 'replay', 'trim', 'tool', 'large', 'status', 'earlier', 'disconnect'])('recovers the window after %s', reason => {
    const { session, rows, show } = hidden()
    const history = session.history
    rows([answer('new')])
    if (reason === 'duplicate') rows([answer('new')])
    if (reason === 'agent') history.batcher.queueSubagent('key', 'name', 'id', [answer('child')])
    if (reason === 'replay') {
      rows([answer('old')], true)
      history.replaying = false
    }
    if (reason === 'trim') history.cachedJsonlEntries.shift()
    if (reason === 'tool') rows([{ ...answer('call'), message: { content: [{ type: 'tool_use' }] } }])
    if (reason === 'large') rows(Array.from({ length: 150 }, (_, i) => answer('later' + i)))
    if (reason === 'status') history.setStatus({ status: 'watching', replayComplete: true })
    if (reason === 'earlier') rows([{ ...answer('earlier'), _pos: 10 }])
    if (reason === 'disconnect') session.enterState({ status: 'disconnected' })
    expect(show()).toHaveLength(4500)
  })

  it('never sends a previous conversation after a reset', () => {
    const { session, rows, show } = hidden()
    rows([answer('old')])
    session.history.resetForNewConversation(true)
    rows([answer('fresh')])
    expect(show()).toEqual([answer('fresh')])
  })
})
