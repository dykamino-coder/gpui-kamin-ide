import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { folderName } from './stats-format'
import { TokenSessions, type SessionRow } from './token-sessions'

vi.mock('../../services/http', () => ({ callJson: vi.fn() }))
import { callJson } from '../../services/http'

const ask = vi.mocked(callJson)
const row = (sessionId: string) => ({ sessionId }) as SessionRow
const ids = (list: TokenSessions) => list.rows.value?.map((r) => r.sessionId)
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  ask.mockReset()
})

/** A request that ends as a cancelled fetch does. */
const untilCancelled = (_name: unknown, args: { signal: AbortSignal }) =>
  new Promise((_, reject) => args.signal.addEventListener('abort', () => reject(new Error('AbortError'))))

it('says nothing about a request it cancelled itself', async () => {
  ask.mockImplementationOnce(untilCancelled as never)
  const list = new TokenSessions('user', 'all')
  list.open()
  list.close()
  await settle()
  expect(list.error.value).toBeNull()
  expect(list.loading.value).toBe(true)
})

it('reports a failure while the statistics are being prepared', async () => {
  ask.mockResolvedValueOnce({ sessions: [], building: { pct: 40 } }).mockRejectedValueOnce(new Error('HTTP 502'))
  const list = new TokenSessions('user', 'all')
  list.open()
  await settle()
  expect(list.building.value).toBe(40)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(list.error.value).toBe('Error: HTTP 502')
  expect(list.building.value).toBeNull()
  expect(list.loading.value).toBe(false)
})

it('stops asking once closed', async () => {
  ask.mockResolvedValue({ sessions: [], building: { pct: 40 } })
  const list = new TokenSessions('user', 'all')
  list.open()
  await settle()
  list.close()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(ask).toHaveBeenCalledTimes(1)
})

it('appends pages by the cursor, one at a time, and keeps them when a page fails', async () => {
  ask
    .mockResolvedValueOnce({ sessions: [row('a'), row('b')], total: 3, next: 'cursor' })
    .mockRejectedValueOnce(new Error('HTTP 502'))
    .mockResolvedValueOnce({ sessions: [row('c')], total: 3, next: null })
  const list = new TokenSessions('user', 'codex')
  list.open()
  await settle()
  list.more()
  list.more()
  await settle()
  expect(ids(list)).toEqual(['a', 'b'])
  expect(list.error.value).toBe('Error: HTTP 502')
  list.more()
  await settle()
  expect(ids(list)).toEqual(['a', 'b', 'c'])
  expect(list.error.value).toBeNull()
  expect(list.next.value).toBeNull()
  expect(ask).toHaveBeenCalledTimes(3)
  expect(ask.mock.calls[2]![1]).toMatchObject({ query: { engine: 'codex', before: 'cursor' } })
})

it.each([
  [{ skipped: 1, fileRemoved: true }, 'skipped 1 transcript'],
  [{ fileRemoved: false }, 'did not confirm'],
  [{}, 'did not confirm'],
])('reports incomplete deletion with %j', async (result, warning) => {
  ask.mockResolvedValueOnce({ sessions: [row('a')] }).mockResolvedValueOnce({ removed: ['a'], ...result })
  const list = new TokenSessions('user', 'all')
  list.open()
  await settle()
  expect(await list.remove('a')).toContain(warning)
  expect(ids(list)).toEqual([])
})

it.each([true, false])('refreshes on a lost reply without repeating deletion (removed = %s)', async (removed) => {
  ask
    .mockResolvedValueOnce({ sessions: [row('a')] })
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce({ sessions: removed ? [] : [row('a')] })
  const list = new TokenSessions('user', 'all')
  list.open()
  await settle()
  const deleting = list.remove('a')
  await list.remove('a')
  await expect(deleting).rejects.toThrow('lost')
  await settle()
  expect(ids(list)).toEqual(removed ? [] : ['a'])
  expect(ask.mock.calls.map(([route]) => route)).toEqual([
    'token.sessions',
    'dashboard.session.delete',
    'token.sessions',
  ])
})

it('counts a deleted chat out', async () => {
  ask
    .mockResolvedValueOnce({ sessions: [row('a'), row('b'), row('c')], total: 7, next: 'cursor' })
    .mockResolvedValueOnce({ removed: ['a', 'c', 'elsewhere'], fileRemoved: true })
  const list = new TokenSessions('user', 'all')
  list.open()
  await settle()
  expect(await list.remove('a')).toBeUndefined()
  expect(ids(list)).toEqual(['b'])
  expect(list.total.value).toBe(5)
})

it.each([
  [null, '—'],
  ['/home/user/work/my-first-project', 'user/work/my-first-project'],
  ['C:\\work\\my-first-project', 'C:/work/my-first-project'],
  ['home-user-1a2b3c4d5e-work-project', 'user/work/project'],
])('names the folder %s', (folder, name) => expect(folderName(folder)).toBe(name))
