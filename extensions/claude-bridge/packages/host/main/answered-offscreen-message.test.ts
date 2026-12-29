import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('./mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('./mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('./sync/sync-client', () => ({
  syncUserData: vi.fn(async () => ({ ok: true })), syncProjectData: vi.fn(async () => ({ ok: true })),
  resetSyncTimers: vi.fn(), refreshComponents: vi.fn(async () => {}),
}))
import type { SubmissionUpdate } from '@kamin/bridge-submissions'
import { messageLedgers } from '../message-ledgers'
import type { AgentEngine, ConnectionConfig } from '../shared/types'
import { Server } from './restarted-server.test-support'
import { initBridgeState } from './bridge-state'
import { TabManager } from './tab-manager'

// INC-2026-0381: a chat that is not on screen is sent no rows, but the host reads
// them. A message they show is delivered, and no restart may doubt it again.

let root: string, server: Server | undefined
let stop = () => {}
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'answered-offscreen-')); initBridgeState(root); vi.stubEnv('KAMIN_CACHE_DIR', root) })
afterEach(async () => { stop(); await server?.stop(); server = undefined; vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })

function start(port: number, engine: AgentEngine) {
  stop()
  const config = { serverUrl: `http://127.0.0.1:${port}`, token: 'synthetic' }
  const told: Array<[string, SubmissionUpdate]> = []
  let ledger: ReturnType<typeof messageLedgers>['submissions'] | undefined
  const send = (channel: string, ...args: unknown[]) => {
    if (ledger?.observe({ kind: 'event', channel, args } as never) === false) return
    if (channel === 'session:submission' && (args[1] as { id?: string })?.id) told.push(args as [string, SubmissionUpdate])
  }
  const tabs = new TabManager({ isDestroyed: () => false, webContents: { send } } as never)
  const { drafts, submissions } = messageLedgers({ config: () => config as never, tabs, root, broadcast: send })
  ledger = submissions
  for (const conversationId of ['writes', 'shown'])
    tabs.resumeSession({ ...config, cwd: '/synthetic', engine, conversationId } as ConnectionConfig & { conversationId: string })
  for (const { id } of tabs.listTabs()) drafts.bound(id)
  // A killed process tells nobody.
  stop = () => { ledger = undefined; tabs.dispose(); stop = () => {} }
  const tab = tabs.listTabs().find(({ conversationId }) => conversationId === 'writes')!.id
  const receipt = () => submissions.snapshot().filter(({ channel, args }) =>
    channel === 'session:submission' && (args as unknown[])[0] === tab).map(({ args }) => (args as [string, SubmissionUpdate])[1]).find(({ id }) => id === 'message-1')
  return { port, tabs, submissions, tab, receipt, told: () => told.filter(([id]) => id === tab).map(([, update]) => update) }
}

/** Two chats; the one off screen sends a message and gets `rows` of answer. */
async function answered(engine: AgentEngine, length: number, size = 1) {
  server = await Server.start()
  const first = start(server.port, engine)
  expect(first.tabs.getActiveTabId()).not.toBe(first.tab)
  await expect.poll(() => server!.started.includes('writes'), { timeout: 10_000 }).toBe(true)
  expect(await first.submissions.submitMessage(first.tab, 'question', 'message-1')).toBe(true)
  await expect.poll(() => server!.sent, { timeout: 10_000 }).toEqual([['writes', 'question']])
  const at = (second: number) => new Date(Date.now() + second * 1000).toISOString()
  const rows = [
    { type: 'user', uuid: 'row-0', timestamp: at(0), submissionId: 'message-1', message: { role: 'user', content: 'question' } },
    ...Array.from({ length }, (_, i) => ({ type: 'assistant', uuid: `row-${i + 1}`, timestamp: at(i + 1),
      message: { role: 'assistant', content: [{ type: 'text', text: `part ${i} `.repeat(size) }] } })),
  ].map((row, i) => ({ ...row, _ord: i, _pos: i * 100, _posEnd: (i + 1) * 100 }))
  const sessionId = server.session('writes')
  server.tell('writes', { type: 'jsonl:status', sessionId, status: 'watching', replayComplete: true, fileHead: 'head' })
  server.tell('writes', { type: 'session:submission', sessionId, id: 'message-1', state: 'read', uuid: 'row-0' })
  server.tell('writes', { type: 'jsonl:entries', sessionId, entries: rows })
  await expect.poll(() => first.tabs.getConnection(first.tab)!.getChatEntries(10).length, { timeout: 10_000 }).toBeGreaterThan(3)
  return first
}

it.each<[AgentEngine, number]>([['claude', 3], ['claude', 300], ['codex', 300], ['antigravity', 300]])(
  'a message answered off screen is delivered, before and after a restart: %s, %i rows of answer', async (engine, length) => {
    const first = await answered(engine, length)
    const { port } = server!
    expect(first.receipt()).toMatchObject({ state: 'read', committed: true })
    // Its page gets the rows when it is shown: a receipt that outran them would take the message off the screen.
    expect(first.told().some(({ committed }) => committed)).toBe(false)
    await first.submissions.flush()

    await server!.stop()
    const second = start(port, engine)
    server = await Server.start(port)
    await expect.poll(() => server!.started.includes('shown'), { timeout: 15_000 }).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(second.receipt()?.state ?? 'read').toBe('read')
    expect(second.told().filter(({ state }) => state === 'uncertain')).toEqual([])
    expect(server.sent).toEqual([])
  }, 60_000)

// Earlier versions left such a message open in the journal: a person has it there now.
it.each<[string, number, number]>([['many rows', 300, 1], ['large rows', 30, 8000]])(
  'a message an earlier version left open is found above a long answer in the local copy: %s', async (_name, length, size) => {
    const first = await answered('claude', length, size)
    await first.submissions.flush()
    await server!.stop()
    await new Promise(resolve => setTimeout(resolve, 1500)) // the copy's cursor is written once a second
    stop()
    const name = readdirSync(root, { recursive: true }).map(String).find(file => file.endsWith('workspace-submissions-v2.json'))!
    const file = path.join(root, name)
    const state = JSON.parse(readFileSync(file, 'utf8'))
    expect(state.submissions).toHaveLength(1)
    delete state.submissions[0].receipt.committed
    writeFileSync(file, JSON.stringify(state))
    // No server: only the copy can tell.
    const second = start(first.port, 'claude')
    await expect.poll(() => second.receipt(), { timeout: 10_000 }).toMatchObject({ state: 'read', committed: true })
    expect(second.told().filter(({ state }) => state === 'uncertain')).toEqual([])
  }, 60_000)
