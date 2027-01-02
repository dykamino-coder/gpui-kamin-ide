// An expired sign-in changes no file: the turn it fails is the first to know,
// and every other chat is told from there.
import { afterEach, expect, it, vi } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { ClaudeAuthMonitor, setClaudeAuthForTests } from '../engine/engine-auth'
import type { PtySession } from '../types/pty'
import { noteLiveRecords } from './live-records'

afterEach(() => setClaudeAuthForTests(null))

const session = { id: 's1', ws: { readyState: 3 } } as unknown as PtySession
const row = (error: string) =>
  [
    { type: 'assistant', uuid: 'f1', isApiErrorMessage: true, error, message: { content: [] } },
  ] as unknown as JsonlEntry[]

function monitor() {
  let loggedIn = true
  const probe = vi.fn(async () => ({ loggedIn }))
  const onChange = vi.fn()
  setClaudeAuthForTests(new ClaudeAuthMonitor({ probe, onChange }))
  return { probe, onChange, expire: () => (loggedIn = false) }
}

it.each([['claude' as const], [undefined]])(
  'a turn of %s refused for its sign-in makes the server look again',
  async (engine) => {
    const { probe, onChange, expire } = monitor()
    noteLiveRecords(session, engine, row('authentication_failed'))
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(true), 10_000)
    expire()
    noteLiveRecords(session, engine, row('authentication_failed'))
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(false))
    expect(probe).toHaveBeenCalledTimes(2)
  },
)

it('another failure, or another engine, asks nothing', async () => {
  const { probe } = monitor()
  noteLiveRecords(session, 'claude', row('rate_limit'))
  noteLiveRecords(session, 'codex', row('authentication_failed'))
  await import('./engine-drivers')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(probe).not.toHaveBeenCalled()
})
