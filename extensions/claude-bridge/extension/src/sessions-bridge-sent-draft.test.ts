import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BridgeHost } from './bridge-host'

// An accepted message and the draft it was sent from are one fact: after a
// stop at any point the input never holds a message that is already on its way
// (a second Enter would send it twice), and the message is filed once.

const k = vi.hoisted(() => ({
  sessions: [] as any[],
  active: undefined as any,
  activeListener: undefined as undefined | ((s: any) => void),
  sessionsListener: undefined as undefined | ((e: any) => void),
  created: 0,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}))
vi.mock('kaminide', () => {
  const sessions = {
    get active() {
      return k.active
    },
    get all() {
      return k.sessions
    },
    projects: [{ id: 'none', folderPath: null }],
    updateSession: vi.fn(async (id: string, patch: { metadata?: Record<string, unknown> }) => {
      const s = k.sessions.find((x) => x.id === id)
      if (s) Object.assign(s, { metadata: { ...s.metadata, ...patch.metadata } })
      return s
    }),
    setActiveSession: vi.fn((id: string) => {
      k.active = k.sessions.find((x) => x.id === id)
      k.activeListener?.(k.active)
    }),
    createSession: vi.fn(async () => {
      const s = { id: `native-${++k.created}`, name: 'New', projectId: 'none', open: true, lastOpened: 0, metadata: {} }
      k.sessions.push(s)
      return s
    }),
    onDidChangeActiveSession: (fn: (s: any) => void) => {
      k.activeListener = fn
      return { dispose() {} }
    },
    onDidChangeSessions: (fn: (e: any) => void) => {
      k.sessionsListener = fn
      return { dispose() {} }
    },
  }
  return { sessions }
})
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { removeListener: vi.fn(), on: vi.fn(), handle: (channel: string, fn: (...args: unknown[]) => unknown) => k.handlers.set(channel, fn) },
}))
vi.mock('@kamin/bridge-host/main/ws/kaminide-tab', () => ({
  ConnectionManager: class {
    constructor(private config: { engine?: string }) {}
    connect = vi.fn()
    disconnect = vi.fn()
    dispose = vi.fn()
    setRendererMuted = vi.fn()
    getState = () => ({ status: 'disconnected', authority: 'synthetic', revision: 1 })
    getExtendedState = () => ({ status: 'disconnected' })
    getWorkspacePermission = () => 'bypassPermissions' as const
    getPermissionSelection = () => undefined
    getEngine = () => this.config.engine ?? 'claude'
    replayJsonlToRenderer = vi.fn()
  },
}))
vi.mock('@kamin/bridge-host/main/sync/sync-client', () => ({ syncUserData: vi.fn(), syncProjectData: vi.fn(), resetSyncTimers: vi.fn() }))
import { TabManager } from '@kamin/bridge-host/main/tab-manager'
import { SessionsBridge } from './sessions-bridge'
import { registerDraftsIPC, type NativeDrafts } from '@kamin/bridge-host/main/ipc/drafts'
import { NativeSubmissions } from '@kamin/bridge-host/main/native-submissions'
import { acceptSent, bindSentDrafts } from '@kamin/bridge-host/main/sent-draft'

const cfg = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }
let dir: string
let bridge: SessionsBridge | undefined
/** One KaminIDE start over the same disk: tabs, drafts, the message ledger. */
function start() {
  bridge?.dispose()
  const tm = new TabManager({ isDestroyed: () => false, webContents: { send: vi.fn() } } as any)
  const drafts = registerDraftsIPC({
    storageDir: () => dir,
    config: () => cfg,
    published: vi.fn(),
    tabIds: () => tm.listTabs().map((tab) => tab.id),
  })
  const submissions = new NativeSubmissions({
    storageDir: () => dir,
    config: () => cfg,
    publish: vi.fn(),
    entries: () => [],
    chat: (tabId) => drafts.chat(tabId),
  })
  bindSentDrafts(submissions, drafts)
  const h = {
    getTabManager: () => tm,
    getConfigStore: () => ({ onDidChange: () => () => {}, get: () => cfg, getDefaultEngine: () => 'claude' }),
    getDrafts: () => drafts,
  }
  bridge = new SessionsBridge(h as unknown as BridgeHost, vi.fn())
  bridge.install()
  return { tab: tm.getActiveTabId()!, drafts, submissions }
}
const draft = async (tab: string) => (await k.handlers.get('workspace:draft:get')!({}, tab) as { value: { text: string } }).value.text
async function type(tab: string, text: string) {
  const { revision } = await k.handlers.get('workspace:draft:get')!({}, tab) as { revision: number }
  expect(await k.handlers.get('workspace:draft:update')!({}, tab, revision, { text, attachments: [] })).toMatchObject({ accepted: true })
}
const filed = (s: NativeSubmissions, id: string) =>
  s.snapshot().filter((frame) => frame.channel === 'session:submission' && (frame.args as Array<{ id?: string } | undefined> | undefined)?.[1]?.id === id).length

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sent-draft-'))
  k.sessions = [{ id: 'native-a', name: 'A', projectId: 'none', open: true, lastOpened: 2, metadata: {} }]
  k.active = k.sessions[0]
  k.created = 0
  k.handlers.clear()
})
afterEach(() => {
  bridge?.dispose()
  bridge = undefined
  fs.rmSync(dir, { recursive: true, force: true })
})

it('accepting a message clears its draft at once; a stop before any draft frame leaves the input empty', async () => {
  const first = start()
  await type(first.tab, 'send me once')
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, 'send me once', 'sub-1'])).toBe(true)
  // No draft frame from the page: the host cleared it with the acceptance.
  expect(await draft(first.tab)).toBe('')
  const second = start()
  expect(await draft(second.tab)).toBe('')
  expect(filed(second.submissions, 'sub-1')).toBe(1)
  // The page's replayed frame is the same message: filed once, not sent again.
  expect(await acceptSent(second.submissions, second.drafts, 'pty-submit-text', [second.tab, 'send me once', 'sub-1'])).toBe(false)
})

it('a stop between the ledger write and the draft clear: on restore the ledger wins', async () => {
  const first = start()
  await type(first.tab, 'written, not cleared')
  // The ledger reaches disk; the process stops before the draft is cleared.
  const stopped: Pick<NativeDrafts, 'sentFrom' | 'clearSent'> = { sentFrom: first.drafts.sentFrom, clearSent: () => new Promise<void>(() => {}) }
  expect(await acceptSent(first.submissions, stopped, 'pty-submit-text', [first.tab, 'written, not cleared', 'sub-2'])).toBe(true)
  expect(await draft(first.tab)).toBe('written, not cleared')
  const second = start()
  expect(await draft(second.tab)).toBe('')
  expect(filed(second.submissions, 'sub-2')).toBe(1)
})

it('the user\'s next text stays: only the very draft the message was sent from is cleared', async () => {
  const first = start()
  await type(first.tab, 'same words')
  const stopped: Pick<NativeDrafts, 'sentFrom' | 'clearSent'> = { sentFrom: first.drafts.sentFrom, clearSent: () => {} }
  expect(await acceptSent(first.submissions, stopped, 'pty-submit-text', [first.tab, 'same words', 'sub-3'])).toBe(true)
  await type(first.tab, 'next thought')
  await type(first.tab, 'same words') // typed again on purpose: a newer revision
  expect(await draft(start().tab)).toBe('same words')
})

it('a message composed with editor context or attachments clears the draft it came from', async () => {
  const first = start()
  const attachments = [{ path: 'C:/synthetic/shot.png', name: 'shot.png', ext: 'png' }]
  const { revision } = k.handlers.get('workspace:draft:get')!({}, first.tab) as { revision: number }
  await k.handlers.get('workspace:draft:update')!({}, first.tab, revision, { text: 'look', attachments })
  const message = 'look\nC:/synthetic/shot.png'
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, message, 'sub-4', { text: 'look', attachments }])).toBe(true)
  expect(await draft(first.tab)).toBe('')
})

it('a send before the page saved its text: that save is cleared when it lands, and a stop then leaves the input empty', async () => {
  const first = start()
  await type(first.tab, 'half typ')
  const { revision } = k.handlers.get('workspace:draft:get')!({}, first.tab) as { revision: number }
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, 'half typed and sent', 'sub-6'])).toBe(true)
  expect(await draft(first.tab)).toBe('half typ')
  // The page's save of the whole text was on its way: it lands after the send.
  expect(await k.handlers.get('workspace:draft:update')!({}, first.tab, revision, { text: 'half typed and sent', attachments: [] }))
    .toMatchObject({ accepted: true, state: { value: { text: '' } } })
  expect(await draft(start().tab)).toBe('')
})

it('after such a send, the user\'s next text is kept', async () => {
  const first = start()
  await type(first.tab, 'draft before')
  const { revision } = k.handlers.get('workspace:draft:get')!({}, first.tab) as { revision: number }
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, 'sent from elsewhere', 'sub-7'])).toBe(true)
  await k.handlers.get('workspace:draft:update')!({}, first.tab, revision, { text: 'something else', attachments: [] })
  expect(await draft(first.tab)).toBe('something else')
})

it('a queued message given back to the input right after its send stays there (Escape, dismissal, refusal)', async () => {
  const back = [
    (s: ReturnType<typeof start>) => acceptSent(s.submissions, s.drafts, 'session:escape', [s.tab]),
    (s: ReturnType<typeof start>) => s.drafts.forgetSent(s.tab),
    (s: ReturnType<typeof start>) => s.drafts.observe({ kind: 'event', channel: 'session:submission',
      args: [s.tab, { id: 'sub-8', state: 'cancelled', rejected: true }] } as never),
  ]
  for (const giveBack of back) {
    const first = start()
    const { revision } = k.handlers.get('workspace:draft:get')!({}, first.tab) as { revision: number }
    expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, 'queued then taken back', 'sub-8'])).toBe(true)
    await giveBack(first)
    // The page puts the text back and saves it on the store it last saw.
    expect(await k.handlers.get('workspace:draft:update')!({}, first.tab, revision, { text: 'queued then taken back', attachments: [] }))
      .toMatchObject({ accepted: true, state: { value: { text: 'queued then taken back' } } })
    expect(await draft(start().tab)).toBe('queued then taken back')
    fs.rmSync(dir, { recursive: true, force: true })
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sent-draft-'))
  }
})

it('a message that is not the draft (typed elsewhere, a different text) leaves the draft alone', async () => {
  const first = start()
  await type(first.tab, 'unrelated draft')
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [first.tab, '/rename', 'sub-5'])).toBe(true)
  expect(await draft(first.tab)).toBe('unrelated draft')
  expect(await draft(start().tab)).toBe('unrelated draft')
})
it('Escape saves original drafts before dismissal, once even with two views and a failed first save', async () => {
  const { tab, drafts, submissions } = start()
  const attachment = { path: 'C:/shots/one.png', name: 'one.png', ext: 'png' }
  for (const id of ['one', 'two']) {
    const source = { text: id, attachments: [attachment] }
    await acceptSent(submissions, drafts, 'pty-submit-text', [tab, id + '\n' + attachment.path, id, source])
    submissions.observe({ kind: 'event', channel: 'session:submission', args: [tab, { id, state: 'fallback' }] })
    expect(submissions.submissionDraft(tab, id)).toEqual(source)
  }
  await type(tab, 'next')
  const escape = (store: NativeDrafts) => acceptSent(submissions, store, 'session:escape', [tab, ['one', 'two', 'one'], 'restore'])
  expect(await escape({ ...drafts, returnQueue: () => false })).toBe(true)
  expect(await draft(tab)).toBe('next')
  expect(submissions.submissionDraft(tab, 'one', true)).toBeDefined()
  expect(await escape(drafts)).toBe(true)
  expect(await escape(drafts)).toBe(true)
  expect(submissions.submissionDraft(tab, 'one', true)).toBeUndefined()
  expect(k.handlers.get('workspace:draft:get')!({}, tab)).toMatchObject({
    value: { text: 'one\ntwo\nnext', attachments: [attachment] },
  })
  await submissions.flush()
})
