import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const { handlers, marker } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => Promise<any>>(),
  marker: vi.fn(),
}))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: (...args: any[]) => Promise<any>) => handlers.set(name, handler) },
}))
vi.mock('./plugins/handlers-install', () => ({ getHookApprovalReviewMarker: marker }))
vi.mock('../sync/sync-client', () => ({ syncUserData: vi.fn(), resetSyncTimers: vi.fn() }))
vi.mock('@kamin/bridge-host/main/bridge-state', () => ({ bridgeStatePath: (file: string) => path.join(root, file) }))

let root: string, settings: string
const draft = { event: 'Stop', handler: { type: 'command', command: 'echo done' } }
const invoke = (name: string, ...args: unknown[]) => handlers.get('hooks:' + name)!({}, ...args)
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-hook-config-'))
  settings = path.join(root, '.claude', 'settings.json')
  fs.mkdirSync(path.dirname(settings))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  vi.resetModules()
  const { registerHooksIPC } = await import('./hooks')
  registerHooksIPC({ configStore: { get: () => ({ serverUrl: 'ws://fixture.invalid/ws', token: 'fixture' }) } as any })
})
afterEach(() => {
  handlers.clear()
  marker.mockReset()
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
