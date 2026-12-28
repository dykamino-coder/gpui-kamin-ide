import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { opened, syncUserData, syncProjectData } = vi.hoisted(() => ({
  opened: [] as { base: string; inside: string; changed: () => void; close: ReturnType<typeof vi.fn> }[],
  syncUserData: vi.fn(async (..._args: unknown[]) => ({ ok: true })),
  syncProjectData: vi.fn(async (..._args: unknown[]) => ({ ok: true })),
}))
vi.mock('./folder-watch', () => ({
  FolderWatch: class {
    close = vi.fn()
    constructor(readonly base: string, readonly inside: string, readonly changed: () => void) { opened.push(this) }
  },
}))
const helper = vi.hoisted(() => ({ trees: {} as object | null }))
vi.mock('../../tree-watcher', () => ({ treeWatcher: () => helper.trees }))
vi.mock('../sync/sync-client', () => ({ syncUserData, syncProjectData, resetSyncTimers: vi.fn() }))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { handle: vi.fn() }, shell: {} }))
import { publishChangedComponents } from './open-chats'

type Row = { id: string; waits?: string; config: { serverUrl: string; token: string; cwd?: string } }
let rows: Row[]
let tell: () => void
let stop: () => void
const chat = (id: string, cwd?: string, more: Partial<Row> = {}): Row =>
  ({ id, config: { serverUrl: 'http://one', token: 'a', ...(cwd ? { cwd } : {}) }, ...more })
const open = () => opened.filter(({ close }) => !close.mock.calls.length)
const show = (...next: Row[]) => { rows = next; tell() }

const start = () => publishChangedComponents({
  listTabs: () => rows as never,
  getTab: (id: string) => rows.find((row) => row.id === id) as never,
  onDidChangeTabs: (listener) => { tell = listener; return () => { tell = () => {} } },
})

beforeEach(() => {
  opened.length = 0
  vi.clearAllMocks()
  rows = []
  stop = start()
})
afterEach(() => { stop() })

it('has one watch for a folder and one for the home, until the last chat closes', () => {
  expect(opened).toHaveLength(0)
  show(chat('1', '/work/a'), chat('2', '/work/a'))
  tell()
  expect(open().map(({ inside }) => inside).sort()).toEqual(['', '.claude'])
  show(chat('2', '/work/a'))
  expect(open()).toHaveLength(2)
  show()
  expect(open()).toHaveLength(0)
})

it('leaves a chat alone that has not started', () => {
  show(chat('1', '/work/a', { waits: 'dormant' }))
  expect(opened).toHaveLength(0)
  show(chat('1', '/work/a', { waits: 'syncing' }))
  expect(open()).toHaveLength(2)
})

it('uploads a changed project once for each account that has a chat there', () => {
  const other = chat('3', '/work/a')
  other.config.token = 'b'
  show(chat('1', '/work/a'), chat('2', '/work/a'), other, chat('4', '/work/b'))
  open().find(({ base, inside }) => inside && base.endsWith('a'))!.changed()
  expect(syncProjectData.mock.calls).toEqual([
    ['http://one', 'a', '/work/a', { force: true }],
    ['http://one', 'b', '/work/a', { force: true }],
  ])
  expect(syncUserData).not.toHaveBeenCalled()
})

it('uploads the changed home once for each account', () => {
  show(chat('1', '/work/a'), chat('2', '/work/b'), chat('3'))
  open().find(({ inside }) => !inside)!.changed()
  expect(syncUserData.mock.calls).toEqual([['http://one', 'a', { force: true }]])
  expect(syncProjectData).not.toHaveBeenCalled()
})

it('ends with the host', () => {
  show(chat('1', '/work/a'))
  stop()
  expect(open()).toHaveLength(0)
})

it.runIf(process.platform === 'win32')('says so and watches nothing on Windows without the watching process', () => {
  const said = vi.spyOn(console, 'info').mockImplementation(() => {})
  stop()
  helper.trees = null
  stop = start()
  helper.trees = {}
  show(chat('1', '/work/a'))
  expect(opened).toHaveLength(0)
  expect(said).toHaveBeenCalledOnce()
  said.mockRestore()
})
