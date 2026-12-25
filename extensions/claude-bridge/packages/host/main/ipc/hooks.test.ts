import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { handlers, marker, announce } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<any>>(),
  marker: vi.fn(),
  announce: vi.fn(),
}))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: (...args: any[]) => Promise<any>) => handlers.set(name, handler) },
}))
vi.mock('../sync/hook-approvals', () => ({ getHookApprovalReviewMarker: marker, announceHookReview: announce, trackHookUpload: (upload: unknown) => upload,
  reviewedHashes: (_id: string, _stored: unknown, hashes: string[]) => [...new Set(hashes)] }))
const uploads = vi.hoisted(() => ({ refreshComponents: vi.fn(), syncUserData: vi.fn(), syncProjectData: vi.fn(), resetSyncTimers: vi.fn() }))
vi.mock('../sync/sync-client', () => uploads)
vi.mock('../bridge-state', () => ({ bridgeStatePath: (file: string) => path.join(root, file) }))

let root: string, settings: string
const draft = { event: 'Stop', handler: { type: 'command', command: 'echo done' } }
const invoke = (name: string, ...args: unknown[]) => handlers.get('hooks:' + name)!({}, ...args)
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-hook-config-'))
  settings = path.join(root, '.kbridge', 'settings.json')
  fs.mkdirSync(path.dirname(settings))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  vi.resetModules()
  const { registerHooksIPC } = await import('./hooks')
  uploads.syncUserData.mockReset().mockResolvedValue({ ok: true })
  uploads.syncProjectData.mockReset().mockResolvedValue({ ok: true })
  registerHooksIPC({
    configStore: { get: () => ({ serverUrl: 'ws://fixture.invalid/ws', token: 'fixture' }) } as any,
    getProjectPaths: () => ['/a', '/b', '/a'],
  })
})
afterEach(() => {
  handlers.clear()
  marker.mockReset()
  announce.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  fs.rmSync(root, { recursive: true, force: true })
})

it.each(['{"keep":', '[]', '{"hooks":[]}'])('preserves an unreadable configuration %s', async text => {
  fs.writeFileSync(settings, text)
  expect((await invoke('save', draft)).ok).toBe(false)
  expect(fs.readFileSync(settings, 'utf8')).toBe(text)
})

it('keeps unrelated fields in a UTF-8 BOM file', async () => {
  fs.writeFileSync(settings, '\ufeff{"keep":true}')
  expect((await invoke('save', draft)).ok).toBe(true)
  expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toMatchObject({ keep: true })
})

it('rejects a stale update and invalid deletion indices without changing the file', async () => {
  await invoke('save', draft)
  const before = fs.readFileSync(settings)
  expect((await invoke('save', { ...draft, index: { matcherIdx: 0, handlerIdx: 1 } })).ok).toBe(false)
  for (const index of [-1, 1, 0.1, undefined]) expect((await invoke('delete', 'Stop', 0, index)).ok).toBe(false)
  expect(fs.readFileSync(settings)).toEqual(before)
})

it('moves only the edited handler even when the destination has the same index', async () => {
  const original = { ...draft, matcher: 'Read' }
  const index = { matcherIdx: 0, handlerIdx: 0 }
  await invoke('save', original)
  const target = { event: 'PostToolUse', matcher: 'Write', handler: { type: 'command', command: 'echo other' } }
  await invoke('save', target)
  expect((await invoke('save', { ...draft, event: target.event, index, original })).ok).toBe(true)
  expect((await invoke('list')).hooks).toEqual({
    PostToolUse: [{ matcher: 'Write', hooks: [target.handler] }, { hooks: [draft.handler] }],
  })
})

it('isolates a matcher edit and rejects a stale editor after the sibling shifts index', async () => {
  const other = { type: 'command', command: 'echo keep' }
  fs.writeFileSync(settings, JSON.stringify({ hooks: { Stop: [{ matcher: 'old', hooks: [draft.handler, other] }] } }))
  const edit = { ...draft, matcher: 'new', original: { ...draft, matcher: 'old' }, index: { matcherIdx: 0, handlerIdx: 0 } }
  expect((await invoke('save', edit)).ok).toBe(true)
  expect((await invoke('save', edit)).ok).toBe(false)
  expect((await invoke('list')).hooks.Stop).toEqual([
    { matcher: 'old', hooks: [other] }, { matcher: 'new', hooks: [draft.handler] },
  ])
})

it('passes literal argv to the local test process', async () => {
  const values = [' a b ', '', '$HOME & more']
  const args = ['-e', 'console.log(JSON.stringify(process.argv.slice(1)))', ...values]
  const result = await invoke('test', { event: 'Stop', handler: { type: 'command', command: 'node', args, timeout: 3 } })
  expect(result).toMatchObject({ ok: true, effectiveHost: 'local', result: { exitCode: 0 } })
  expect(JSON.parse(result.result.stdout)).toEqual(values)
})

it('merges concurrent reviews after their asynchronous lookups', async () => {
  let finish!: () => void
  marker.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
  const slow = invoke('set-plugin-approval', 'first', ['a'])
  await invoke('set-plugin-approval', 'second', ['b'])
  finish()
  await slow
  expect((await invoke('get-plugin-approval', 'second')).hashes).toEqual(['b'])
  expect((await invoke('get-plugin-approval', 'first')).hashes).toEqual(['a'])
})

it('surfaces a rejected clear request and gives the HTTP call a deadline', async () => {
  const request = vi.fn().mockResolvedValue(new Response('', { status: 503 }))
  vi.stubGlobal('fetch', request)
  expect(await invoke('clear-log')).toMatchObject({ ok: false, error: expect.stringContaining('503') })
  expect(request.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal)
})

it('publishes fresh approval snapshots for the user and every open project, including revocation', async () => {
  for (const hashes of [['a'], []]) {
    uploads.syncProjectData.mockClear()
    expect(await invoke('set-plugin-approval', 'p@local', hashes)).toEqual({ ok: true })
    expect(await invoke('plugin-approval-upload', 'p@local')).toEqual({ ok: true, live: true })
    expect(uploads.syncUserData).toHaveBeenLastCalledWith('ws://fixture.invalid/ws', 'fixture', { force: true })
    expect(uploads.syncProjectData.mock.calls.map(call => call.slice(2))).toEqual([
      ['/a', { force: true }], ['/b', { force: true }],
    ])
  }
})

it('answers a save without waiting for its upload, and tells how the upload ended apart from it', async () => {
  let end!: (result: { ok: boolean; error?: string }) => void
  uploads.syncUserData.mockReturnValueOnce(new Promise(resolve => { end = resolve }))
  expect(await invoke('set-plugin-approval', 'p@local', ['a'])).toEqual({ ok: true })
  expect((await invoke('get-plugin-approval', 'p@local')).hashes).toEqual(['a'])
  const ended = invoke('plugin-approval-upload', 'p@local')
  end({ ok: false, error: 'HTTP 503' })
  expect(await ended).toEqual({ ok: false, error: 'HTTP 503' })
  await invoke('set-plugin-approval', 'p@local', ['a'])
  expect(await invoke('plugin-approval-upload', 'p@local')).toMatchObject({ ok: true })
  expect(await invoke('plugin-approval-upload', 'never-reviewed')).toEqual({ ok: true })
})

it('does not announce a synced review when plugin uploads are disabled', async () => {
  const { bindHomeSyncStore } = await import('../sync/home-sync')
  bindHomeSyncStore({ section: () => ({ off: ['plugins'] }), setSection: () => {} })
  try {
    await invoke('set-plugin-approval', 'p@local', ['a'])
    expect(await invoke('plugin-approval-upload', 'p@local')).toEqual({ ok: true, live: false })
  } finally {
    bindHomeSyncStore(null)
  }
})

it.each([false, true])('lists hooks referenced by plugin manifests (array=%s)', async array => {
  const dir = path.join(root, '.kbridge', 'plugins')
  fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true })
  const plugin = 'fixture@local'
  fs.writeFileSync(settings, JSON.stringify({ enabledPlugins: { [plugin]: true } }))
  fs.writeFileSync(path.join(dir, 'installed_plugins.json'), JSON.stringify({ plugins: { [plugin]: [{ installPath: dir }] } }))
  const refs = ['one.json', 'two.json']
  fs.writeFileSync(path.join(dir, '.claude-plugin/plugin.json'), JSON.stringify({ hooks: array ? refs : refs[0] }))
  for (const command of refs) {
    const hooks = { PostToolUse: [{ hooks: [{ type: 'command', command }] }] }
    fs.writeFileSync(path.join(dir, command), JSON.stringify({ hooks }))
  }
  const { hooks } = await invoke('list-all')
  expect(hooks.map((item: any) => item.handler.command)).toEqual(array ? refs : refs.slice(0, 1))
})

it('lists the hooks of both project settings files', async () => {
  const cwd = path.join(root, 'project')
  fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true })
  for (const file of ['settings.json', 'settings.local.json']) {
    const hooks = { Stop: [{ hooks: [{ type: 'command', command: file }] }] }
    fs.writeFileSync(path.join(cwd, '.claude', file), JSON.stringify({ hooks }))
  }
  const { hooks } = await invoke('list-all', cwd)
  expect(hooks.map((item: any) => [item.handler.command, item.source.kind])).toEqual([
    ['settings.json', 'project'],
    ['settings.local.json', 'project'],
  ])
})

it('announces a review once it is saved, and again once the server has it', async () => {
  const steps: string[] = []
  announce.mockImplementation((id: string) => {
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'plugin-hook-approvals.json'), 'utf8'))
    steps.push(`announce ${id} ${saved[id]}`)
  })
  uploads.syncUserData.mockImplementation(async () => { steps.push('upload'); return { ok: true } })
  await invoke('set-plugin-approval', 'p@local', ['a'])
  await invoke('plugin-approval-upload', 'p@local')
  expect(steps).toEqual(['announce p@local a', 'upload', 'announce p@local a'])

  // A failed upload leaves the server's report as it was.
  steps.length = 0
  uploads.syncUserData.mockResolvedValueOnce({ ok: false, error: 'HTTP 503' })
  await invoke('set-plugin-approval', 'p@local', ['b'])
  await invoke('plugin-approval-upload', 'p@local')
  expect(steps).toEqual(['announce p@local b'])
})

it.each(['active', 'get-log', 'get-library'])('reports an unavailable hook route for %s', async name => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 503 })))
  await expect(invoke(name, ...(name === 'active' ? ['session'] : []))).rejects.toThrow()
})
