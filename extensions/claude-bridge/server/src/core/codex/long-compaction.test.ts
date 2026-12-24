import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { beginCompaction, endCompaction } from '../pty/compaction-progress'
import { CodexHost } from './codex-host'
import { CodexAgentSession } from './codex-session'
import { FakeCodexProcess } from './fixtures/fake-process'

const TEN_MINUTES = 600_000
let proc: FakeCodexProcess
let session: CodexAgentSession
beforeEach(async () => {
  vi.useFakeTimers()
  proc = new FakeCodexProcess({
    'thread/start': () => ({ thread: { id: 't1', model: 'gpt-5.5', cwd: '/w', path: null }, model: 'gpt-5.5' }),
    'turn/start': () => ({ turn: { id: 'u1', status: 'inProgress', error: null } }),
    'thread/compact/start': () => ({}),
    'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
  })
  session = await CodexAgentSession.start({ host: new CodexHost(proc), cwd: '/w', model: 'gpt-5.5' })
})
afterEach(() => vi.useRealTimers())

const turn = (method: string, id: string) => proc.notify(method, { threadId: 't1', turn: { id, status: 'completed' } })
const watch = (work: Promise<void>) => {
  const outcome = vi.fn()
  work.then(() => outcome('done'), outcome)
  return outcome
}
const settle = () => vi.advanceTimersByTimeAsync(0)

it('waits for a compaction that takes ten minutes', async () => {
  const outcome = watch(session.compact())
  await settle()
  turn('turn/started', 'c1')
  await vi.advanceTimersByTimeAsync(TEN_MINUTES)
  expect(outcome).not.toHaveBeenCalled()
  proc.notify('item/completed', { threadId: 't1', turnId: 'c1', item: { type: 'contextCompaction', id: 'c' } })
  turn('turn/completed', 'c1')
  await settle()
  expect(outcome).toHaveBeenCalledExactlyOnceWith('done')
})

it('runs after a reply of ten minutes', async () => {
  await session.send('work')
  turn('turn/started', 'u1')
  const outcome = watch(session.compact())
  await vi.advanceTimersByTimeAsync(TEN_MINUTES)
  expect(outcome).not.toHaveBeenCalled()
  turn('turn/completed', 'u1')
  await settle()
  expect(proc.requests('thread/compact/start')).toHaveLength(1)
})

it('says so when codex never starts it', async () => {
  const outcome = watch(session.compact())
  await vi.advanceTimersByTimeAsync(120_000)
  expect(outcome).toHaveBeenCalledExactlyOnceWith(new Error('codex did not start the compaction'))
})

it('shows the compaction until its end', async () => {
  const send = vi.fn()
  const chat = { id: 's1', ws: { readyState: 1, bufferedAmount: 0, send } } as unknown as PtySession
  const running = () => JSON.parse(String(send.mock.lastCall?.[0])).entry.__streaming
  const owner = {}
  beginCompaction(chat, owner, 0)
  await vi.advanceTimersByTimeAsync(TEN_MINUTES)
  expect(running()).toBe(true)
  endCompaction(chat, owner)
  await settle()
  expect(running()).toBe(false)
})
