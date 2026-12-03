import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EXECUTOR_LIMITS, McpExecutorJournal } from './mcp-executor-journal'
import { McpTaskExecutor } from './mcp-task-executor'
import type { McpOutcome } from './mcp-result-outbox'

let directory: string
let journal: McpExecutorJournal
const limits = { ...EXECUTOR_LIMITS }
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'kamin-executor-contract-'))
  journal = new McpExecutorJournal(directory)
})
afterEach(async () => {
  vi.restoreAllMocks()
  Object.assign(EXECUTOR_LIMITS, limits)
  if (!directory.startsWith(path.join(os.tmpdir(), 'kamin-executor-contract-'))) throw new Error('Unexpected test directory')
  await fs.rm(directory, { recursive: true, force: true })
})
const outcome = (requestId = 'task'): Extract<McpOutcome, { type: 'mcp:response' }> => ({ type: 'mcp:response', requestId, result: { exitCode: 0, content: [{ type: 'text', text: 'effect committed' }] } })

it.each(['running', 'completed', 'acknowledged'] as const)(
  'keeps the executor identity and %s execution fact across every restart', async state => {
    const identity = await journal.id()
    expect(await journal.claim('owner', 'task')).toEqual({ state: 'new' })
    const cancelled = vi.fn()
    journal.attachCancellation('owner', 'task', cancelled)
    journal.cancel('other', 'task')
    expect(cancelled).not.toHaveBeenCalled()
    journal.cancel('owner', 'task')
    expect(cancelled).toHaveBeenCalledOnce()
    expect(await journal.claim('owner', 'task')).toEqual({ state: 'running' })
    const saved = state === 'running' ? undefined : await journal.complete('owner', outcome())
    if (state === 'acknowledged') await journal.acknowledge('owner', 'task')
    for (let restart = 0; restart < 3; restart++) {
      journal = new McpExecutorJournal(directory)
      expect(await journal.id()).toBe(identity)
      expect(await journal.claim('owner', 'task')).toEqual(state === 'completed'
        ? { state, outcome: saved } : { state: state === 'running' ? 'indeterminate' : state })
      // A different task owner cannot acquire or cancel this owner's command.
      expect(await journal.claim('other-' + restart, 'task')).toEqual({ state: 'new' })
    }
  },
)

it.each(['claim', 'outcome', 'acknowledgement'] as const)(
  'never admits a side effect or forgets a result after a failed %s write', async stage => {
    await journal.id()
    if (stage !== 'claim') await journal.claim('owner', 'task')
    if (stage === 'acknowledgement') await journal.complete('owner', outcome())
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('disk unavailable'))
    if (stage === 'claim') {
      await expect(journal.claim('owner', 'task')).rejects.toThrow('disk unavailable')
      rename.mockRestore()
      expect(await journal.claim('owner', 'task')).toEqual({ state: 'new' })
    } else if (stage === 'outcome') {
      await expect(journal.complete('owner', outcome())).rejects.toThrow('disk unavailable')
      rename.mockRestore()
      // Re-offer retries the saved factual result, not execution.
      expect(await journal.claim('owner', 'task')).toMatchObject({ state: 'completed', outcome: outcome() })
      expect(await journal.complete('owner', { ...outcome(), result: 'late cancellation' })).toMatchObject(outcome())
    } else {
      await expect(journal.acknowledge('owner', 'task')).rejects.toThrow('disk unavailable')
      rename.mockRestore()
      journal = new McpExecutorJournal(directory)
      expect(await journal.claim('owner', 'task')).toMatchObject({ state: 'completed', outcome: outcome() })
      await journal.acknowledge('owner', 'task')
      expect(await journal.claim('owner', 'task')).toEqual({ state: 'acknowledged' })
    }
  },
)

it.each(['unreadable', 'corrupt'] as const)('keeps %s receipts unresolved while admitting unrelated work', async fault => {
  await journal.claim('owner', 'task')
  const receipt = (await fs.readdir(directory)).find(name => /^[a-f0-9]{64}\.json$/.test(name))!
  const file = path.join(directory, receipt)
  const original = await fs.readFile(file, 'utf8')
  const read = fs.readFile.bind(fs)
  if (fault === 'corrupt') await fs.writeFile(file, 'null')
  else vi.spyOn(fs, 'readFile').mockImplementation((...args: Parameters<typeof fs.readFile>) => {
    if (String(args[0]) === file) return Promise.reject(Object.assign(new Error('unreadable'), { code: 'EIO' }))
    return read(...args)
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  journal = new McpExecutorJournal(directory)
  expect(await journal.claim('owner', 'task')).toEqual({ state: 'indeterminate' })
  expect(await journal.claim('healthy', 'task')).toEqual({ state: 'new' })
  expect(console.warn).toHaveBeenCalled()
  vi.restoreAllMocks()
  await fs.writeFile(file, original)
  expect(await journal.claim('owner', 'task')).toEqual({ state: 'indeterminate' })
})

it('releases result byte reservations on acknowledgement without forgetting stale offers', async () => {
  EXECUTOR_LIMITS.bytes = 2 * (EXECUTOR_LIMITS.resultBytes + 4096) + 1024
  await journal.claim('owner', 'a')
  await journal.claim('owner', 'b')
  await expect(journal.claim('owner', 'c')).rejects.toThrow('journal is full')
  const huge = { ...outcome('a'), result: { exitCode: 0, isError: false, content: [{ type: 'text', text: 'x'.repeat(EXECUTOR_LIMITS.resultBytes * 2) }] } } as McpOutcome
  expect(await journal.complete('owner', huge)).toMatchObject({ result: { exitCode: 0, isError: false, outputTruncated: true } })
  await journal.acknowledge('owner', 'a')
  journal = new McpExecutorJournal(directory)
  expect(await journal.claim('owner', 'a')).toEqual({ state: 'acknowledged' })
  expect(await journal.claim('owner', 'c')).toEqual({ state: 'new' })
})

it.each(['result-ack', 'receipt-ack', 'cleanup-failure'] as const)(
  'reconciles retained outcomes across restart and lost %s without an offer', async boundary => {
    let executor = new McpTaskExecutor(journal)
    const executorId = await executor.id()
    await journal.claim('owner', 'task')
    await executor.complete({ ...outcome(), taskOwner: 'owner', executorId })
    const deliver = vi.fn(async (value: McpOutcome) => value)
    const send = vi.fn()
    const transport = { owner: 'owner', sessionId: 'new-session', current: () => true, send, deliver }
    if (boundary !== 'result-ack') await executor.acknowledge({ type: 'mcp:result-ack', sessionId: 'old-session', requestId: 'task', taskOwner: 'owner', executorId, accepted: true }, 'owner')
    executor = new McpTaskExecutor(new McpExecutorJournal(directory))
    await executor.reconcile({ ...transport, owner: 'other' })
    expect(deliver).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
    await executor.reconcile(transport)
    if (boundary === 'result-ack') {
      expect(deliver).toHaveBeenCalledWith(expect.objectContaining(outcome()))
      await executor.acknowledge({ type: 'mcp:result-ack', sessionId: 'new-session', requestId: 'task', taskOwner: 'owner', executorId, accepted: true }, 'owner')
      await executor.reconcile(transport)
    }
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'mcp:receipt', state: 'acknowledged', sessionId: 'new-session' }))
    const ack = { type: 'mcp:receipt-ack' as const, sessionId: 'new-session', requestId: 'task', taskOwner: 'owner', executorId }
    await executor.release(ack, 'other')
    expect((await fs.readdir(directory)).filter(name => /^[a-f0-9]{64}\.json$/.test(name))).toHaveLength(1)
    if (boundary === 'cleanup-failure') {
      const unlink = vi.spyOn(fs, 'unlink').mockRejectedValueOnce(new Error('disk unavailable'))
      await expect(executor.release(ack, 'owner')).rejects.toThrow('disk unavailable')
      unlink.mockRestore()
      executor = new McpTaskExecutor(new McpExecutorJournal(directory))
      await executor.reconcile(transport)
      expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'acknowledged' }))
    }
    await executor.release(ack, 'owner')
    await executor.release(ack, 'owner')
    expect((await fs.readdir(directory)).filter(name => /^[a-f0-9]{64}\.json$/.test(name))).toHaveLength(0)
    send.mockClear()
    await new McpTaskExecutor(new McpExecutorJournal(directory)).reconcile(transport)
    expect(send).not.toHaveBeenCalled()
  },
)

it.each(Array.from({ length: 12 }, (_, seed) => seed + 1))(
  'executes once through shuffled offers, cancellation, disconnect and result replay (seed %i)', async seed => {
    const executor = new McpTaskExecutor(journal)
    const executorId = await executor.id()
    const offer = { type: 'mcp:call' as const, requestId: 'task', taskOwner: 'owner', executorId, toolName: 'Bash', input: {} }
    let current = true
    let finish!: () => void
    const finished = new Promise<void>(resolve => { finish = resolve })
    const cancel = vi.fn()
    const deliver = vi.fn(async (value: McpOutcome) => value)
    const execute = vi.fn(async () => {
      executor.attachCancellation('owner', 'task', cancel)
      await finished
      await executor.complete({ ...outcome(), taskOwner: 'owner', executorId })
    })
    const transport = { owner: 'owner', sessionId: 's', current: () => current, send: vi.fn(), execute, deliver }
    const first = executor.offer(offer, transport)
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    const events = ['offer', 'cancel', 'disconnect', 'reconnect', 'offer', 'offer']
    let random = seed
    for (let i = events.length - 1; i > 0; i--) {
      random = (random * 16807) % 2147483647
      const j = random % (i + 1)
      ;[events[i], events[j]] = [events[j]!, events[i]!]
    }
    for (const event of events) {
      if (event === 'cancel') executor.cancel('owner', 'task')
      else if (event === 'disconnect') current = false
      else if (event === 'reconnect') current = true
      else await executor.offer(offer, transport)
    }
    finish()
    await first
    current = true
    // Server restart/ACK loss replays the immutable result to the new session.
    const restarted = new McpTaskExecutor(new McpExecutorJournal(directory))
    await restarted.offer(offer, { ...transport, sessionId: 'replacement' })
    expect(execute).toHaveBeenCalledOnce()
    expect(deliver).toHaveBeenLastCalledWith(expect.objectContaining(outcome()))
    await restarted.acknowledge({ type: 'mcp:result-ack', sessionId: 'replacement', requestId: 'task', taskOwner: 'owner', executorId, accepted: true }, 'other')
    await restarted.offer(offer, transport)
    const count = deliver.mock.calls.length
    await restarted.acknowledge({ type: 'mcp:result-ack', sessionId: 'replacement', requestId: 'task', taskOwner: 'owner', executorId, accepted: true }, 'owner')
    await new McpTaskExecutor(new McpExecutorJournal(directory)).offer(offer, transport)
    expect(deliver).toHaveBeenCalledTimes(count)
    expect(execute).toHaveBeenCalledOnce()
  },
)
