import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BridgeHost } from './bridge-host'

// INC-2026-0379: a message written in a chat that never had an answer belongs to
// that chat. After a stop at any moment the chat is open again with its message,
// and the message goes out once when the server is back.

const k = vi.hoisted(() => ({
  sessions: [] as any[],
  active: undefined as any,
  listeners: new Set<(s: any) => void>(),
  created: 0,
}))
vi.mock('kaminide', () => ({
  sessions: {
    get active() { return k.active },
    get all() { return k.sessions },
    projects: [{ id: 'none', folderPath: null }],
    updateSession: vi.fn(async (id: string, patch: { metadata?: Record<string, unknown> }) => {
      const s = k.sessions.find((x) => x.id === id)
      if (s) s.metadata = { ...s.metadata, ...patch.metadata }
      return s
    }),
    setActiveSession: vi.fn((id: string) => {
      k.active = k.sessions.find((x) => x.id === id)
      for (const listener of k.listeners) listener(k.active)
    }),
    createSession: vi.fn(async () => {
      const s = { id: `created-${++k.created}`, name: 'New', projectId: 'none', open: true, lastOpened: 0, metadata: {} }
      k.sessions.push(s)
      return s
    }),
    onDidChangeActiveSession: (fn: (s: any) => void) => {
      k.listeners.add(fn)
      return { dispose: () => k.listeners.delete(fn) }
    },
    onDidChangeSessions: () => ({ dispose() {} }),
  },
}))
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('@kamin/bridge-host/main/sync/sync-client', () => ({
  syncUserData: vi.fn(async () => ({ ok: true })), syncProjectData: vi.fn(async () => ({ ok: true })),
  resetSyncTimers: vi.fn(), refreshComponents: vi.fn(async () => {}),
}))
import * as kaminide from 'kaminide'
import { initBridgeState } from '@kamin/bridge-host/main/bridge-state'
import { Server } from '@kamin/bridge-host/main/restarted-server.test-support'
import { TabManager } from '@kamin/bridge-host/main/tab-manager'
import { messageLedgers } from '@kamin/bridge-host/message-ledgers'
import { SessionsBridge } from './sessions-bridge'

let root: string
let port: number
let server: Server | undefined
let stop = () => {}

/** One start of KaminIDE over the same disk. */
function start() {
  stop()
  const config = { serverUrl: `http://127.0.0.1:${port}`, token: 'synthetic' }
  let ledger: ReturnType<typeof messageLedgers>['submissions'] | undefined
  const send = (channel: string, ...args: unknown[]) => { ledger?.observe({ kind: 'event', channel, args } as never) }
  const tabs = new TabManager({ isDestroyed: () => false, webContents: { send } } as never)
  const { drafts, submissions } = messageLedgers({ config: () => config as never, tabs, root, broadcast: send })
  ledger = submissions
  const bridge = new SessionsBridge({
    getTabManager: () => tabs,
    getConfigStore: () => ({ onDidChange: () => () => {}, get: () => config, getDefaultEngine: () => 'claude' }),
    getDrafts: () => drafts,
    setReplayedTabResolver: () => {},
    waitingChats: () => submissions.waitingChats(),
  } as unknown as BridgeHost, vi.fn())
  bridge.install()
  // A killed process tells nobody: neither the ledger nor the sessions hear of its tabs.
  stop = () => { bridge.dispose(); ledger = undefined; tabs.dispose(); stop = () => {} }
  const receipts = () => submissions.snapshot()
    .filter((frame) => frame.channel === 'session:submission')
    .map((frame) => frame.args as unknown as [string, { id?: string; text?: string; state?: string }])
    .filter(([, receipt]) => receipt.id)
  return { tabs, submissions, receipts }
}

const names = ['one', 'two', 'three', 'four']
/** Four new chats, each with its own message, no server. */
async function writeInFourChats() {
  const run = start()
  for (const name of names) {
    kaminide.sessions.setActiveSession(name)
    expect(await run.submissions.submitMessage(run.tabs.getActiveTabId()!, `from ${name}`, `message-${name}`)).toBe(true)
  }
  return run
}

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'waiting-chats-'))
  initBridgeState(root)
  const probe = await Server.start()
  port = probe.port
  await probe.stop()
  k.sessions = names.map((id, i) => ({ id, name: id, projectId: 'none', open: true, lastOpened: i, metadata: { bridge: { conversationId: null, cwd: `/${id}` } } }))
  k.active = k.sessions[0]
  k.created = 0
})
afterEach(async () => {
  stop()
  await server?.stop()
  server = undefined
  rmSync(root, { recursive: true, force: true })
})

const sent = () => server!.sent.map(([, text]) => text).sort()
const all = names.map((name) => `from ${name}`).sort()

it('four new chats come back with their own waiting messages, which go out once', async () => {
  await writeInFourChats()
  const second = start()
  await expect.poll(() => second.receipts().length, { timeout: 10_000 }).toBe(4)
  for (const [tab, receipt] of second.receipts()) {
    expect(receipt.state).toBe('queued')
    expect(`from ${second.tabs.getTab(tab)!.config.cwd!.slice(1)}`).toBe(receipt.text)
  }
  expect(k.sessions).toHaveLength(4)
  server = await Server.start(port)
  await expect.poll(sent, { timeout: 20_000 }).toEqual(all)
  expect(new Set(server.sent.map(([chat]) => chat)).size).toBe(4)
}, 40_000)

it('a message whose session did not reach the disk opens its own chat', async () => {
  await writeInFourChats()
  // KaminIDE writes its sessions a moment later than the message is filed.
  k.sessions = [{ id: 'one', name: 'one', projectId: 'none', open: true, lastOpened: 0, metadata: {} }]
  k.active = k.sessions[0]
  const second = start()
  await expect.poll(() => second.receipts().map(([tab, r]) => `${second.tabs.getTab(tab)?.config.cwd} ${r.text}`).sort(), { timeout: 10_000 })
    .toEqual(names.map((name) => `/${name} from ${name}`).sort())
  await expect.poll(() => k.sessions.length).toBe(5)
  // The chats it opened are kept: a second stop does not open them again.
  const third = start()
  await expect.poll(() => third.receipts().length, { timeout: 10_000 }).toBe(4)
  expect(k.sessions).toHaveLength(5)
  server = await Server.start(port)
  await expect.poll(sent, { timeout: 20_000 }).toEqual(all)
}, 60_000)

it('a message handed over without an answer shows its card and is not sent again', async () => {
  server = await Server.start(port)
  const first = start()
  const tab = first.tabs.getActiveTabId()!
  expect(await first.submissions.submitMessage(tab, 'from one', 'message-one')).toBe(true)
  await expect.poll(sent, { timeout: 15_000 }).toEqual(['from one'])
  await server.stop()
  k.sessions = []
  k.active = undefined
  const second = start()
  await expect.poll(() => second.receipts().map(([, r]) => [r.text, r.state]), { timeout: 10_000 }).toEqual([['from one', 'uncertain']])
  server = await Server.start(port)
  await expect.poll(() => server!.started.length, { timeout: 20_000 }).toBe(1)
  await new Promise((resolve) => setTimeout(resolve, 1500))
  expect(server.sent).toEqual([])
  expect(second.receipts().map(([, r]) => r.text)).toEqual(['from one'])
}, 60_000)