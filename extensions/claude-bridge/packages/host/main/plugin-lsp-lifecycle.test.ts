import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pluginLspManager as manager } from './plugin-lsp'

const fixture = vi.hoisted(() => ({ root: '', spawn: vi.fn(), plugins: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: fixture.spawn }))
// The spawned server is a mock: its command exists for this test.
vi.mock('./plugin-lsp-command', () => ({ lspCommandExists: () => true }))
vi.mock('./plugins/enabled', () => ({ listEnabledInstalledPlugins: fixture.plugins }))
vi.mock('./plugins/effective-manifest', () => ({
  readEffectivePluginManifest: async () => ({
    lspServers: { test: { command: 'fixture', extensionToLanguage: { '.proof': 'test' } } },
  }),
}))
vi.mock('./plugins/options', () => ({
  loadPluginOptions: () => ({}),
  substituteUserConfig: (value: string) => value,
}))

function server() {
  const methods: string[] = []
  const stdout = new EventEmitter()
  const stdin = Object.assign(new EventEmitter(), {
    end() {},
    write(chunk: Buffer) {
      const msg = JSON.parse(chunk.toString().split('\r\n\r\n')[1])
      methods.push(msg.method)
      if (msg.id === undefined) return
      const body = JSON.stringify({ id: msg.id, result: {} })
      stdout.emit('data', Buffer.from(`Content-Length: ${body.length}\r\n\r\n${body}`))
    },
  })
  return Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter(), methods, kill: vi.fn() })
}

const peers: ReturnType<typeof server>[] = []
const file = () => path.join(fixture.root, 'a.proof')
const hover = () => manager.request(file(), 'textDocument/hover', {}, 'tab')

beforeEach(async () => {
  fixture.root = await mkdtemp(path.join(os.tmpdir(), 'bridge-lsp-'))
  vi.spyOn(os, 'homedir').mockReturnValue(fixture.root)
  await writeFile(file(), 'hello')
  fixture.spawn.mockImplementation(() => {
    const peer = server()
    peers.push(peer)
    return peer
  })
  fixture.plugins.mockResolvedValue([{ key: 'test', installPath: fixture.root }])
  await manager.refresh()
  manager.activateTab('tab')
  vi.useFakeTimers()
})

afterEach(async () => {
  await manager.stopTab('tab')
  vi.useRealTimers()
  vi.restoreAllMocks()
  peers.length = 0
  await rm(fixture.root, { recursive: true, force: true })
})

it('tells a file no server serves from a server with nothing to say', async () => {
  const other = path.join(fixture.root, 'a.other')
  await writeFile(other, 'hello')
  expect(await manager.request(other, 'textDocument/hover', {}, 'tab')).toBeUndefined()
  expect(await manager.getDiagnostics(other, 'tab')).toBeUndefined()
  expect(peers).toHaveLength(0)
  expect(await hover()).toEqual([{}])
})

it('reopens unchanged documents after a protocol failure', async () => {
  await hover()
  peers[0].stdout.emit('data', Buffer.from('Bad header\r\n\r\n'))
  await hover()
  expect(peers[1].methods).toContain('textDocument/didOpen')
})

it('cannot restart after the last owner closes during overlapping crash retries', async () => {
  await hover()
  peers[0].emit('close', 1)
  await hover()
  peers[1].emit('close', 1)
  await manager.stopTab('tab')
  await vi.advanceTimersByTimeAsync(31_000)
  expect(peers).toHaveLength(2)
})

it('releases the stability timer when a server crashes', async () => {
  const initial = vi.getTimerCount()
  await hover()
  peers[0].emit('close', 1)
  expect(vi.getTimerCount()).toBe(initial + 1) // only the scheduled retry
})

it('retrieves updated manifests when a restart overlaps an older scan', async () => {
  let finish!: (plugins: unknown[]) => void
  fixture.plugins.mockResolvedValue([]).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const scan = manager.refresh()
  const restart = manager.restart()
  await Promise.resolve()
  finish([{ key: 'removed', installPath: fixture.root }])
  await Promise.all([scan, restart])
  await hover()
  expect(peers).toHaveLength(0)
})

it('keeps a healthy project visible after another project crashes', async () => {
  await hover()
  const second = path.join(fixture.root, 'second')
  await mkdir(second)
  const other = path.join(second, 'b.proof')
  await writeFile(other, 'other')
  await manager.request(other, 'textDocument/hover', {}, 'tab')
  peers[0].emit('close', 1)
  expect((await manager.list())[0].initialized).toBe(true)
})

it('shares discovery for simultaneous requests and still detects later plugin installs', async () => {
  fixture.plugins.mockResolvedValue([])
  await manager.refresh()
  fixture.plugins.mockClear()
  await Promise.all(Array.from({ length: 20 }, hover))
  expect(fixture.plugins).toHaveBeenCalledTimes(1)
  fixture.plugins.mockResolvedValue([{ key: 'test', installPath: fixture.root }])
  await hover()
  expect(peers).toHaveLength(1)
})
