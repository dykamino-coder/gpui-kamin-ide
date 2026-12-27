import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'

const profile = vi.hoisted(() => ({ root: '' }))
vi.mock('vscode', () => ({}))
vi.mock('../bridge-state', () => ({ bridgeStatePath: (file: string) => path.join(profile.root, 'state', file) }))
vi.mock('./oauth-store', () => ({ migrateLegacyStore: () => 0, deleteTokens: vi.fn(), loadTokens: () => null }))
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: vi.fn() }))
vi.mock('./transports/stdio', () => ({
  connectStdio: vi.fn(async (ctx: { servers: Map<string, { status: string }> }, id: string) => { ctx.servers.get(id)!.status = 'connected' }),
  callStdioTool: vi.fn(), stdioWorkingDirectory: () => '/fixture',
}))
// No address of the fixtures is asked for: a runner without DNS waits past the test's time.
vi.mock('./transports/http', () => ({
  connectHttp: vi.fn(async (ctx: { servers: Map<string, { status: string }> }, id: string) => { ctx.servers.get(id)!.status = 'connected' }),
  callHttpTool: vi.fn(), retryableHttpHandshake: () => false,
}))

import { McpServerManager } from './manager'
import { SwitchedOff } from './switched-off'
import { deleteTokens } from './oauth-store'
import { mergeEntry, saveConnector } from './own-connectors'

const file = () => path.join(profile.root, '.kbridge', 'mcp.json')
const read = () => JSON.parse(fs.readFileSync(file(), 'utf8')) as { mcpServers: Record<string, Record<string, unknown>>; [key: string]: unknown }
const write = (value: unknown) => fs.writeFileSync(file(), JSON.stringify(value))
const managers: McpServerManager[] = []
function manager(): McpServerManager {
  const made = new McpServerManager({ isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow)
  managers.push(made)
  return made
}
const byName = (made: McpServerManager, name: string) => made.getServers().find(server => server.name === name)!

// A chat opens while the switch file is waiting for disk. Discovery reads
// the current mcp.json, including an addition or edit already written there.
async function duringScan<T>(made: McpServerManager, act: () => Promise<T>): Promise<T> {
  const save = SwitchedOff.prototype.set
  vi.spyOn(SwitchedOff.prototype, 'set').mockImplementationOnce(async function (this: SwitchedOff, ...args) {
    await made.initAll()
    await save.apply(this, args)
  })
  return act()
}

it('applies a durable switch to the connector refreshed by discovery', async () => {
  write({ mcpServers: { local } })
  const made = manager()
  await made.initAll()
  const { id } = byName(made, 'local')
  await duringScan(made, () => made.toggleServer(id, false))
  expect(byName(made, 'local')).toMatchObject({ id, enabled: false, status: 'disconnected' })
})

it.each(['local', 'renamed'])('returns the saved connector %s when discovery refreshes it during the switch write', async name => {
  write({ mcpServers: { local } })
  const made = manager()
  await made.initAll()
  const { id } = byName(made, 'local')
  const edited = await duringScan(made, () => made.updateServer(id, { name, command: 'changed', args: [] }))
  expect(edited).toMatchObject({ name, command: 'changed' })
  expect(made.getServers()).toMatchObject([{ id: edited!.id, name, command: 'changed', status: 'connected' }])
})

it('adopts the one connector discovery found while Add was saving', async () => {
  const made = manager()
  await made.initAll()
  const added = await duringScan(made, () => made.addServer({ name: 'extra', type: 'stdio', command: 'extra', enabled: true }))
  expect(made.getServers()).toMatchObject([{ id: added.id, name: 'extra', status: 'connected' }])
})

beforeEach(() => {
  profile.root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-own-'))
  fs.mkdirSync(path.join(profile.root, '.kbridge'))
  vi.spyOn(os, 'homedir').mockReturnValue(profile.root)
  vi.stubEnv('LINEAR_KEY', 'resolved-value')
})
afterEach(() => {
  for (const made of managers.splice(0)) made.dispose()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  fs.rmSync(profile.root, { recursive: true, force: true })
})

const linear = {
  type: 'http', url: 'https://mcp.example.test/mcp', headers: { Authorization: 'Bearer ${LINEAR_KEY}' },
  timeout: 5000, alwaysLoad: true, headersHelper: 'helper.sh',
}
const local = { command: 'node', args: ['server.js'], timeout: 9000 }

it('keeps an unreadable file beside the new one when a connector is added', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  fs.writeFileSync(file(), '{"incomplete":')
  await manager().addServer({ name: 'extra', type: 'stdio', command: 'extra', enabled: false })
  expect(read().mcpServers).toEqual({ extra: { type: 'stdio', command: 'extra' } })
  const kept = fs.readdirSync(path.dirname(file())).find(name => name.startsWith('mcp.json.unreadable-'))!
  expect(fs.readFileSync(path.join(path.dirname(file()), kept), 'utf8')).toBe('{"incomplete":')
})

it('does not read or change the connectors of Claude Code', async () => {
  const theirs = path.join(profile.root, '.claude.json')
  fs.writeFileSync(theirs, JSON.stringify({ mcpServers: { local } }))
  const made = manager()
  await made.initAll()
  expect(made.getServers()).toEqual([])
  await made.addServer({ name: 'extra', type: 'stdio', command: 'extra', enabled: false })
  expect(JSON.parse(fs.readFileSync(theirs, 'utf8'))).toEqual({ mcpServers: { local } })
})

it('says at once that a change was not saved, and leaves the connector as it was', async () => {
  write({ mcpServers: { local } })
  const made = manager()
  await made.initAll()
  vi.spyOn(fs.promises, 'rename').mockImplementation(() => { throw new Error('disk is full') })
  const { id } = byName(made, 'local')
  await expect(made.addServer({ name: 'extra', type: 'stdio', command: 'extra', enabled: false })).rejects.toThrow('disk is full')
  await expect(made.updateServer(id, { command: 'other' })).rejects.toThrow('disk is full')
  await expect(made.removeServer(id)).rejects.toThrow('disk is full')
  expect(made.getServers().map(({ name, command }) => [name, command])).toEqual([['local', 'node']])
})

it('shows a connector that its file switches off, and keeps the choice of the person', async () => {
  write({ mcpServers: { local: { ...local, disabled: true } } })
  const made = manager()
  await made.initAll()
  expect(byName(made, 'local').enabled).toBe(false)
  await made.toggleServer(byName(made, 'local').id, true)
  const restarted = manager()
  await restarted.initAll()
  expect(byName(restarted, 'local').enabled).toBe(true)
  await restarted.toggleServer(byName(restarted, 'local').id, false)
  await restarted.initAll()
  expect(byName(restarted, 'local').enabled).toBe(false)
  expect(read().mcpServers.local).toEqual({ ...local, disabled: true })
})

it('leaves the other connectors as they are when one is added, switched off or removed', async () => {
  write({ projects: { a: 1 }, mcpServers: { linear, local } })
  const made = manager()
  await made.initAll()
  const added = await made.addServer({ name: 'extra', type: 'stdio', command: 'extra', enabled: true })
  await vi.waitFor(() => expect(read().mcpServers.extra).toEqual({ type: 'stdio', command: 'extra' }))
  await made.toggleServer(byName(made, 'local').id, false)
  await made.removeServer(added.id)
  await vi.waitFor(() => expect(read().mcpServers.extra).toBeUndefined())
  expect(read()).toEqual({ projects: { a: 1 }, mcpServers: { linear, local } })
})

it('changes only the edited fields and keeps an environment reference and unknown fields', async () => {
  write({ mcpServers: { linear } })
  const made = manager()
  await made.initAll()
  const { id, headers } = byName(made, 'linear')
  expect(headers).toEqual({ Authorization: 'Bearer resolved-value' })
  await made.updateServer(id, { name: 'tracker', url: 'https://mcp.example.test/v2', headers: { ...headers, 'X-Team': 'core' } })
  await vi.waitFor(() => expect(read().mcpServers).toEqual({
    tracker: { ...linear, url: 'https://mcp.example.test/v2', headers: { ...linear.headers, 'X-Team': 'core' } },
  }))
})

it('keeps a switched-off connector off after a re-scan and a restart', async () => {
  write({ mcpServers: { local } })
  const made = manager()
  await made.initAll()
  await made.toggleServer(byName(made, 'local').id, false)
  await made.initAll()
  expect(byName(made, 'local').enabled).toBe(false)
  const restarted = manager()
  await restarted.initAll()
  expect(byName(restarted, 'local').enabled).toBe(false)
  await restarted.toggleServer(byName(restarted, 'local').id, true)
  const again = manager()
  await again.initAll()
  expect(byName(again, 'local').enabled).toBe(true)
})

it('keeps the connection of an unchanged connector on a re-scan and replaces a changed one', async () => {
  write({ mcpServers: { local, other: { command: 'other' } } })
  const made = manager()
  await made.initAll()
  for (const server of made.getServers()) await made.testServer(server.id)
  const before = byName(made, 'local')
  const other = byName(made, 'other')
  expect(before.status).toBe('connected')
  const disconnect = vi.spyOn(made['connections'], 'disconnect')
  write({ mcpServers: { local, other: { command: 'moved' } } })
  await made.initAll()
  expect(disconnect.mock.calls.map(([id]) => id)).toEqual([other.id])
  expect(byName(made, 'local')).toMatchObject({ id: before.id, status: 'connected' })
  expect(byName(made, 'other')).toMatchObject({ id: other.id, command: 'moved' })
})

it('does not bring back a connector that another window has removed', async () => {
  write({ mcpServers: { local } })
  await saveConnector({ id: '1', name: 'gone', type: 'http', url: 'https://gone.example.test', enabled: true }, { create: false })
  expect(read()).toEqual({ mcpServers: { local } })
})

it('keeps the parts of a sign-in that Bridge does not use', () => {
  const oauth = { clientId: 'a', authServerUrl: 'https://auth.example.test', extra: 1 }
  const config = { id: '1', name: 'x', type: 'http' as const, url: 'https://x.example.test', enabled: true }
  expect(mergeEntry({ type: 'http', url: config.url, oauth: { callbackPort: 4000 } }, config)).toMatchObject({ oauth: { callbackPort: 4000 } })
  expect(mergeEntry({ type: 'http', url: config.url, oauth }, { ...config, oauth: { clientId: 'b', authServerUrl: oauth.authServerUrl } }))
    .toMatchObject({ oauth: { ...oauth, clientId: 'b' } })
  expect(mergeEntry({ type: 'http', url: config.url, oauth }, config)).not.toHaveProperty('oauth')
})

it('says that a folder scan failed, and scans again for the next chat', async () => {
  write({ mcpServers: { local } })
  const made = manager()
  await made.initAll()
  const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
  const settled = vi.spyOn(made['consent'], 'resolve').mockImplementationOnce(() => { throw new Error('disk is gone') })
  made.addProjectRoot(profile.root)
  await vi.waitFor(() => expect(reported).toHaveBeenCalledWith(expect.stringContaining('open folder failed'), expect.any(Error)))
  made.addProjectRoot(profile.root)
  await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(2))
  expect(byName(made, 'local')).toBeDefined()
})

it('says that the sign-in of a removed connector stayed on disk', async () => {
  write({ mcpServers: { linear } })
  const made = manager()
  await made.initAll()
  const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(deleteTokens).mockImplementationOnce(() => { throw new Error('locked') })
  await made.removeServer(byName(made, 'linear').id)
  expect(reported).toHaveBeenCalledWith(expect.stringContaining('"linear"'), expect.any(Error))
  expect(made.getServers()).toEqual([])
})
