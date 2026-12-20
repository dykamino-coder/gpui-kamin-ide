// A public BridgeSession's tool calls, row actions and waits behave as a
// KaminIDE tab's: a redelivered call never runs the tool twice, its outcome
// waits for the server's acknowledgement, close-dialog names its dialog,
// Escape takes the queue back, and a wait for a receipt never misses it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession, CLOSED_WARNING, RETURNED_BY_ESCAPE, type ActionRefusal, type SubmissionUpdate } from '../index.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function session(extra: Partial<ConstructorParameters<typeof BridgeSession>[0]> = {}) {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: net.factory, ...extra })
  const receipts: SubmissionUpdate[] = []
  chat.onReceipt((update) => receipts.push(update))
  chat.connect()
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  return { chat, net, receipts }
}

const responses = (frames: Array<Record<string, unknown>>) => frames.filter((frame) => frame.type === 'mcp:response')

it('runs a redelivered tool call once and re-sends its outcome until the session acknowledges it', async () => {
  let runs = 0
  const { chat, net } = session({ conversationId: 'c1', toolCall: async () => ({ run: ++runs }) })
  const call = { type: 'mcp:call', requestId: 'r1', sessionId: 's1', toolName: 'write' }
  net.latest().frame(call)
  await vi.advanceTimersByTimeAsync(0)
  net.latest().frame(call) // the server did not hear the answer and offers the call again
  await vi.advanceTimersByTimeAsync(0)
  expect(runs).toBe(1)
  expect(responses(net.latest().sent)[0]).toEqual({ type: 'mcp:response', requestId: 'r1', result: { run: 1 }, sessionId: 's1' })

  // The socket drops before the acknowledgement: the same session gets the outcome again.
  net.latest().drop()
  await vi.advanceTimersByTimeAsync(1000)
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  net.latest().frame(call)
  await vi.advanceTimersByTimeAsync(0)
  expect(runs).toBe(1)
  expect(responses(net.latest().sent)).toHaveLength(1)
  net.latest().frame({ type: 'mcp:result-ack', sessionId: 's1', requestId: 'r1', accepted: true })
  await vi.advanceTimersByTimeAsync(5000)
  expect(responses(net.latest().sent)).toHaveLength(1)
  chat.close()
})

it('does not run a call again while its outcome waits for the acknowledgement, however long', async () => {
  let runs = 0
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: net.factory, toolCall: async () => ({ run: ++runs }) })
  chat.connect()
  net.latest().open()
  // A task call: its outcome is kept for its owner far longer than a plain one.
  net.latest().frame({ type: 'session:created', sessionId: 's1', mcpTaskOwner: 'owner-1' })
  const call = { type: 'mcp:call', requestId: 'task-1', sessionId: 's1', taskOwner: 'owner-1', toolName: 'write' }
  net.latest().frame(call)
  await vi.advanceTimersByTimeAsync(0)
  expect(runs).toBe(1)
  // No acknowledgement yet, well past the two-minute window of a delivered call.
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  net.latest().frame(call)
  await vi.advanceTimersByTimeAsync(0)
  expect(runs).toBe(1)
  // Acknowledged: the id keeps a repeated offer away for the window after the acknowledgement.
  net.latest().frame({ type: 'mcp:result-ack', sessionId: 's1', requestId: 'task-1', accepted: true })
  await vi.advanceTimersByTimeAsync(60_000)
  net.latest().frame(call)
  await vi.advanceTimersByTimeAsync(0)
  expect(runs).toBe(1)
  chat.close()
})
it('aborts a running call the server withdraws and reports it as running until then', async () => {
  let signal: { aborted: boolean } | undefined
  const { chat, net } = session({
    toolCall: (_call, context) =>
      new Promise((_resolve, reject) => {
        signal = context.signal
        context.signal.addEventListener('abort', () => reject(new Error('withdrawn')), { once: true })
      }),
  })
  net.latest().frame({ type: 'mcp:call', requestId: 'r2', sessionId: 's1', toolName: 'bash' })
  net.latest().frame({ type: 'commands:request' })
  expect(net.latest().last('commands:report')).toEqual({ type: 'commands:report', report: { calls: [{ id: 'r2', output: '' }], shells: [], instance: expect.any(String) } })
  net.latest().frame({ type: 'mcp:cancel', requestId: 'r2' })
  await vi.advanceTimersByTimeAsync(0)
  expect(signal?.aborted).toBe(true)
  expect(net.latest().last('mcp:denied')).toEqual({ type: 'mcp:denied', requestId: 'r2', reason: 'withdrawn', sessionId: 's1' })
  chat.close()
})

it('closes a dialog by its epoch and reports a refused action with the current one', () => {
  const { chat, net } = session()
  const refused: ActionRefusal[] = []
  chat.onActionRefused((refusal) => refused.push(refusal))
  chat.action('row', 'close-dialog', { dialogEpoch: 'e3' })
  expect(net.latest().last('session:submission-action')).toEqual({ type: 'session:submission-action', id: 'row', action: 'close-dialog', dialogEpoch: 'e3' })
  const warning = 'The dialog changed. Check the terminal and use the updated action.'
  net.latest().frame({ type: 'session:submission', sessionId: 's1', id: 'row', actionRejected: true, dialogEpoch: 'e4', warning })
  expect(refused).toEqual([{ id: 'row', warning, dialogEpoch: 'e4' }])
  chat.close()
})

it('escape takes back held messages and asks the server for its queue', async () => {
  const { chat, net, receipts } = session({ conversationId: 'c1' })
  net.latest().drop()
  const id = chat.submit('held')!
  chat.escape()
  expect(receipts.at(-1)).toMatchObject({ id, state: 'cancelled', warning: RETURNED_BY_ESCAPE })
  await vi.advanceTimersByTimeAsync(1000)
  net.latest().open()
  net.latest().frame({ type: 'session:created', sessionId: 's1' })
  expect(net.latest().last('session:submitText')).toBeUndefined()
  chat.escape()
  expect(net.latest().last('session:interrupt')).toEqual({ type: 'session:interrupt', returnQueue: true })
  chat.close()
})

it('settles a message whose final receipt came before the wait', async () => {
  const { chat, net } = session()
  const id = chat.submit('fast')!
  net.latest().frame({ type: 'session:submission', sessionId: 's1', id, text: 'fast', state: 'read' })
  const settled = chat.settled(id, { timeoutMs: 1000 })
  await vi.advanceTimersByTimeAsync(1000)
  await expect(settled).resolves.toMatchObject({ id, state: 'read' })
  chat.close()
})

it('ends a wait when close leaves the message without a final receipt', async () => {
  const { chat } = session()
  const id = chat.submit('sent')!
  const settled = chat.settled(id)
  chat.close()
  await expect(settled).rejects.toThrow(CLOSED_WARNING)
  await expect(chat.settled('unknown')).rejects.toThrow(CLOSED_WARNING)
  const rows: SubmissionUpdate[] = []
  chat.onReceipt((row) => rows.push(row))
  expect(chat.submit('after close')).toBeNull()
  expect(rows).toEqual([expect.objectContaining({ text: 'after close', state: 'cancelled', warning: CLOSED_WARNING })])
})
