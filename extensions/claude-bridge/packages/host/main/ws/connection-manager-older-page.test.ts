import { afterEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
import { ConnectionManager } from './kaminide-tab'

// Offline scroll-up reads the local mirror. A page it cannot serve (not held
// locally, unreadable) is "unavailable", never the start of the history.

const managers: ConnectionManager[] = []
afterEach(() => managers.splice(0).forEach(m => m.dispose()))

function offline(readRange: (beforePos: number, count: number) => Promise<unknown[]>) {
  const publish = vi.fn()
  const manager = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as any,
    { webContents: { send: publish } } as any, 'tab')
  managers.push(manager)
  ;(manager as any).session.history.mirror = { readRange, close: async () => {} }
  const pages = () => publish.mock.calls.filter(([channel]) => channel === 'jsonl:older-page').map(call => call[2])
  return { manager, pages }
}

it('a page the mirror holds is served as records', async () => {
  const f = offline(async () => [{ uuid: 'a', _pos: 0 }])
  await f.manager.loadOlderPage(100, 10)
  expect(f.pages()).toEqual([expect.objectContaining({ beforePos: 100, records: [{ uuid: 'a', _pos: 0 }] })])
  expect(f.pages()[0].unavailable).toBeUndefined()
})

it('a page the mirror does not hold or cannot read is unavailable, not the start', async () => {
  const empty = offline(async () => [])
  await empty.manager.loadOlderPage(100, 10)
  expect(empty.pages()).toEqual([expect.objectContaining({ beforePos: 100, records: [], unavailable: true })])
  const broken = offline(async () => { throw new Error('EIO') })
  await broken.manager.loadOlderPage(100, 10)
  expect(broken.pages()).toEqual([expect.objectContaining({ beforePos: 100, records: [], unavailable: true })])
})

it('never serves an unbounded mirror page into the first archive', async () => {
  const read = vi.fn(async () => [{ uuid: 'live' }])
  const f = offline(read)
  const range = { fromTs: '', toTs: '2026-12-01' }
  await f.manager.loadOlderPage(100, 10, range)
  expect(read).not.toHaveBeenCalled()
  expect(f.pages()).toEqual([{ beforePos: 100, ...range, unavailable: true, records: [] }])
})

it('discards an offline read if the tab changes conversations', async () => {
  const f = offline(async () => [{ uuid: 'old' }])
  const loading = f.manager.loadOlderPage(100, 10)
  ;(f.manager as any).session.identity.conversationId = 'other'
  await loading
  expect(f.pages()).toEqual([])
})
