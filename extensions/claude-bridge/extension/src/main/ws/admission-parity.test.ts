// One server sequence at the library's two entries: a program's BridgeSession
// and a KaminIDE tab (SessionTab, through its adapter). Both admit frames by
// session/admission.ts; this checks that they take the same history from the
// same frames, so the public session cannot drift from the tab again.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession } from '@kamin/bridge-client'
import { fakeSockets } from '../../../../packages/client/test/fake-socket'
import { manager } from './connection-test-manager'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('@kamin/bridge-host/main/mcp/tools/shell-prewarm', () => ({ prewarmShellTools: vi.fn() }))

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
const stamp = (conversationId: string, revision: number) => ({ sessionId: 's1', conversationId, revision })
const entries = (uuid: string, conversationId: string, revision: number) =>
  ({ type: 'jsonl:entries', entries: [{ type: 'user', uuid, message: { content: uuid } }], ...stamp(conversationId, revision) })

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** The transcript rows each entry takes for `frames`, after a confirmed session on A. */
function both(frames: Array<Record<string, unknown>>): { session: string[]; tab: string[] } {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: net.factory, conversationId: A })
  const heard: string[] = []
  chat.onMessage((frame) => {
    if (frame.type === 'jsonl:entries') for (const row of frame.entries as Array<{ uuid: string }>) heard.push(row.uuid)
  })
  chat.connect()
  net.latest().open()
  const tab = manager({ cwd: '/work' })
  for (const frame of [{ type: 'session:created', sessionId: 's1' }, { type: 'session:conversation-id', ...stamp(A, 1) }, ...frames]) {
    net.latest().frame(frame)
    tab.internal.session.dispatchMessage(frame)
  }
  vi.runOnlyPendingTimers()
  chat.close()
  const cached = (tab.internal.session.history.cachedJsonlEntries ?? []) as Array<{ uuid?: string }>
  return { session: heard, tab: cached.map((row) => row.uuid ?? '') }
}

it('drops history of the conversation it left at both entries, even after the change', () => {
  const taken = both([
    { type: 'session:conversation-id', ...stamp(B, 2) },
    entries('old', A, 1),
    entries('new', B, 2),
  ])
  expect(taken.session).toEqual(['new'])
  expect(taken.tab).toEqual(taken.session)
})

it('holds history of a revision not announced yet at both entries and takes it after the announcement', () => {
  const early = both([entries('next', B, 2)])
  expect(early.session).toEqual([])
  expect(early.tab).toEqual([])
  const announced = both([entries('next', B, 2), { type: 'session:conversation-id', ...stamp(B, 2) }])
  expect(announced.session).toEqual(['next'])
  expect(announced.tab).toEqual(announced.session)
})