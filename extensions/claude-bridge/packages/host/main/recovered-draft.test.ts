import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs, { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const open = vi.hoisted(() => ({ project: undefined as string | undefined }))
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() },
  workspace: { get workspaceFolders() { return open.project && [{ uri: { fsPath: open.project } }] } } }))
vi.mock('./mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('./mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('./sync/sync-client', () => ({
  syncUserData: vi.fn(async () => ({ ok: true })), syncProjectData: vi.fn(async () => ({ ok: true })),
  resetSyncTimers: vi.fn(), refreshComponents: vi.fn(async () => {}),
}))
import { ipcMain } from '@kaminide/host-compat'
import { messageLedgers } from '../message-ledgers'
import type { ConnectionConfig } from '../shared/types'
import { initBridgeState } from './bridge-state'
import { TabManager } from './tab-manager'

// A chat closed with an unsent message gives it back as a draft in a chat of
// its own: one the person can really send from, and is told of until then.

const CLOSED = 'The original chat closed. Check this draft before sending.'
// Nothing listens here: a message can only wait.
const config = { serverUrl: 'http://127.0.0.1:9', token: 'synthetic' }
const choice = { engine: 'claude', model: 'claude-gone-9-9', effort: 'low' }
let root: string, project: string, sub: string, host: ReturnType<typeof start>
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'recovered-draft-'))
  open.project = project = path.join(root, 'project')
  sub = path.join(project, 'sub')
  mkdirSync(sub, { recursive: true })
  initBridgeState(root)
})
afterEach(() => { vi.restoreAllMocks(); host.tabs.closeAllTabs(); rmSync(root, { recursive: true, force: true }) })

/** A host over the same storage: the second one is the host after a restart. */
function start() {
  const told: unknown[][] = []
  let ledger: ReturnType<typeof messageLedgers>['submissions'] | undefined
  const send = (channel: string, ...args: unknown[]) => {
    if (channel === 'workspace:draft:notice') told.push(args)
    ledger?.observe({ kind: 'event', channel, args } as never)
  }
  const tabs = new TabManager({ isDestroyed: () => false, webContents: { send } } as never)
  const { submissions } = messageLedgers({ config: () => config as never, tabs, root, broadcast: send })
  ledger = submissions
  const invoke = (channel: string, ...args: unknown[]) => ipcMain.invokeHandler(channel, {} as never, ...args) as Promise<any>
  return { tabs, submissions, told, invoke }
}

it('only rules out a missing native Enter once its stamped connection is gone', async () => {
  host = start()
  const tab = host.tabs.createTab({ ...config, cwd: project, ...choice } as ConnectionConfig)
  const live = host.tabs.getConnection(tab)!.getState().authority
  const ask = (stamp: string, shown = tab) =>
    host.invoke('submission:draft', shown, 'message-1', 'native-admission', stamp, tab)
  expect(await ask(live)).toBe('pending')
  expect(await ask('previous')).toBe('not-received')
  expect(await ask('')).toBeNull()
  expect(await ask(live, 'unbound')).toBeNull()
  expect(await host.invoke('submission:draft', tab, 'message-1', 'admission')).toEqual({ admitted: false })
  const other = host.tabs.createTab({ ...config, cwd: sub, ...choice } as ConnectionConfig)
  expect(await ask(live, other)).toBe('pending')
  expect(await host.submissions.submitMessage(tab, 'written offline', 'message-1')).toBe(true)
  expect(await ask(live)).toBe('received')
  expect(await ask('previous')).toBe('received')
  await host.submissions.flush()
})

/** Writes a message in a chat of `cwd` and closes the chat: the draft's new chat. */
async function recover(cwd: string, before = () => {}) {
  host = start()
  const id = host.tabs.createTab({ ...config, cwd, ...choice } as ConnectionConfig)
  expect(await host.submissions.submitMessage(id, 'written offline', 'message-1')).toBe(true)
  before()
  expect(host.told).toEqual([])
  host.tabs.closeTab(id)
  await expect.poll(() => host.told.length, { timeout: 8_000 }).toBe(1)
  const [tab, notice, selection] = host.told[0]!
  const chat = host.tabs.listTabs().find(row => row.id === tab)!
  expect((await host.invoke('workspace:draft:get', tab)).value.text).toBe('written offline')
  expect([chat.engine, chat.model, chat.effort]).toEqual(['claude', 'claude-gone-9-9', 'low'])
  expect(selection).toEqual({ engine: 'claude', model: 'claude-gone-9-9' })
  return { id: String(tab), cwd: chat.cwd, notice }
}

/** The host starts again with the draft's chat open, and a page reads its draft. */
async function restart(chat: { id: string; cwd: string }) {
  host.tabs.closeAllTabs()
  host = start()
  host.tabs.createTab({ ...config, cwd: chat.cwd, ...choice } as ConnectionConfig, { id: chat.id, dormant: true })
  const draft = await host.invoke('workspace:draft:get', chat.id)
  await new Promise(resolve => setTimeout(resolve, 100))
  return { text: draft.value.text, told: host.told }
}

it('keeps the folder of the closed chat while it exists', async () => {
  expect(await recover(sub)).toMatchObject({ cwd: sub, notice: CLOSED })
})

it('puts a draft whose folder is gone into the open project, and names both', async () => {
  expect(await recover(sub, () => rmSync(sub, { recursive: true }))).toMatchObject({ cwd: project,
    notice: `The folder ${sub} is gone. This draft is now in ${project}. ${CLOSED}` })
})

it('says so when no project is open either', async () => {
  open.project = undefined
  expect(await recover(sub, () => rmSync(sub, { recursive: true }))).toMatchObject({ cwd: '',
    notice: `The folder ${sub} is gone. This draft is now in a chat without a folder. ${CLOSED}` })
})

it('moves nothing while the disk of the folder is not connected, and is silent of it once it is', async () => {
  const stat = fs.promises.stat, disk = path.parse(sub).root
  const away = vi.spyOn(fs.promises, 'stat').mockImplementation((async (target: string) => {
    if (target === sub || target === disk) throw Object.assign(new Error('no such disk'), { code: 'ENOENT' })
    return stat(target)
  }) as never)
  const chat = await recover(sub)
  expect(chat).toMatchObject({ cwd: sub,
    notice: `The folder ${sub} is not available now. Connect its disk before sending, or copy this draft to another chat. ${CLOSED}` })
  away.mockRestore()
  expect((await restart(chat)).told).toEqual([[chat.id, CLOSED, { engine: 'claude', model: 'claude-gone-9-9' }]])
})

it('says it again after a restart, with the choice of the chat', async () => {
  const chat = await recover(sub, () => rmSync(sub, { recursive: true }))
  expect(await restart(chat)).toEqual({ text: 'written offline',
    told: [[chat.id, chat.notice, { engine: 'claude', model: 'claude-gone-9-9' }]] })
})

it.each([
  ['dismissed', (id: string) => host.invoke('workspace:draft:dismiss', id), 'written offline'],
  ['sent or emptied', async (id: string) => {
    const { revision } = await host.invoke('workspace:draft:get', id)
    await host.invoke('workspace:draft:update', id, revision, { text: '', attachments: [] })
  }, ''],
])('is over once the draft is %s', async (_how, act, text) => {
  const chat = await recover(sub)
  await act(chat.id)
  expect(await restart(chat)).toEqual({ text, told: [] })
})
