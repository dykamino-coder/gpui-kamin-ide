import { flushStateWrites } from '../../state-writer'
import { SwitchedOff } from './switched-off'
import { SavedKeys } from './saved-keys'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExternalMcpServerConfig } from '../../shared/types'
import { LazyTools, mcpConnectionFingerprint } from './lazy-tools'
import { getMcpStore, loadToolSchemaCache, saveToolSchemaCache, toolSchemaKey } from './state-persistence'
import type { McpServerState } from './transports/context'

const profile = vi.hoisted(() => ({ root: '' }))
vi.mock('../bridge-state', () => ({ bridgeStatePath: (file: string) => path.join(profile.root, file) }))

const tool = { name: 'lookup', description: 'Find', inputSchema: { type: 'object' } }
const file = () => path.join(profile.root, 'mcp-tool-schemas.json')
/** Everything the profile has on disk. */
const onDisk = () => fs.readdirSync(profile.root).map((name) => fs.readFileSync(path.join(profile.root, name), 'utf8')).join('\n')
const mode = () => fs.statSync(file()).mode & 0o777
const config: ExternalMcpServerConfig = { id: 'a', name: 'db', type: 'stdio', enabled: true, command: 'node', env: { API_TOKEN: 'secret-value' } }
const stopped = { config, status: 'disconnected', toolSchemas: new Map() } as unknown as McpServerState

beforeEach(() => { profile.root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-cache-')) })
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(profile.root, { recursive: true, force: true })
})

it('loads healthy connectors and drops an entire partial or empty catalog for cold discovery', async () => {
  const [healthy, partial] = [toolSchemaKey('healthy'), toolSchemaKey('partial')]
  fs.writeFileSync(file(), JSON.stringify({ [healthy]: [tool], missing: null, [partial]: [tool, {}], empty: [], invalid: [{ ...tool, inputSchema: [] }] }))
  expect(loadToolSchemaCache()).toEqual({ [healthy]: [tool] })
})

it('keeps the tools of a connector without its env, for this user alone', async () => {
  const tools = new LazyTools()
  tools.harvest([{ ...stopped, status: 'connected', toolSchemas: new Map([['lookup', tool]]) } as unknown as McpServerState])
  await flushStateWrites()
  expect(onDisk()).toContain('lookup')
  expect(onDisk()).not.toContain('secret-value')
  if (process.platform !== 'win32') expect(mode()).toBe(0o600)
  expect(new LazyTools().of(stopped)).toEqual([tool])
})

it('takes the env out of a file of an earlier version at the first read, and keeps the tools', async () => {
  fs.writeFileSync(file(), JSON.stringify({ [mcpConnectionFingerprint(config)]: [tool], [`${mcpConnectionFingerprint(config)}2`]: [] }), { mode: 0o644 })
  fs.writeFileSync(`${file()}.tmp`, 'secret-value, from a write that was cut off')
  const tools = new LazyTools()
  await flushStateWrites()
  expect(onDisk()).not.toContain('secret-value')
  if (process.platform !== 'win32') expect(mode()).toBe(0o600)
  expect(tools.of(stopped)).toEqual([tool])
  expect(tools.canWait(stopped)).toBe(true)
})

it('does not write a file that is right already', async () => {
  await saveToolSchemaCache({ [toolSchemaKey('a')]: [tool] })
  const rename = vi.spyOn(fs.promises, 'rename')
  loadToolSchemaCache()
  await flushStateWrites()
  expect(rename).not.toHaveBeenCalled()
})

it('leaves nothing of a file that cannot be read', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  fs.writeFileSync(file(), '{"secret-value')
  expect(loadToolSchemaCache()).toEqual({})
  await flushStateWrites()
  expect(onDisk()).toBe('')
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-value')
})

it.each([true, false])('commits concurrent choices together before granting consent (fail %s)', async fail => {
  const allowed = new SavedKeys('allowed.json')
  const open = fs.promises.open
  let started!: () => void, release!: () => void
  const waiting = new Promise<void>(r => { started = r })
  const gate = new Promise<void>(r => { release = r })
  const rename = vi.spyOn(fs.promises, 'rename')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (...args) => {
    const handle = await open(...args)
    const sync = handle.sync.bind(handle)
    handle.sync = async () => {
      started()
      await gate
      if (fail) throw new Error('disk full')
      await sync()
    }
    return handle
  })
  const first = allowed.set(['first', true])
  const second = allowed.set(['second', true])
  await waiting
  try {
    expect(allowed.has('first')).toBe(false)
    expect(allowed.has('second')).toBe(false)
    expect(rename).not.toHaveBeenCalled()
    await new SavedKeys('other.json').set(['other', true])
  } finally { release() }
  const results = await Promise.allSettled([first, second])
  expect(results.map(r => r.status)).toEqual(fail ? ['rejected', 'rejected'] : ['fulfilled', 'fulfilled'])
  expect(rename).toHaveBeenCalledTimes(fail ? 1 : 2)
  await allowed.set(['third', true])
  const again = new SavedKeys('allowed.json')
  expect(again.has('third')).toBe(true)
  expect(again.has('first')).toBe(!fail)
  expect(again.has('second')).toBe(!fail)
})

const busy = () => Object.assign(new Error('busy'), { code: 'EBUSY' })

it('keeps earlier choices on a failed read and merges a retry from disk', async () => {
  const allowed = new SavedKeys('allowed.json')
  const target = path.join(profile.root, 'allowed.json')
  fs.writeFileSync(target, '["first"]')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => { throw busy() })
  expect(allowed.has('first')).toBe(false)
  expect(allowed.has('first')).toBe(true)
  vi.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(busy())
  await expect(allowed.set(['second', true])).rejects.toMatchObject({ code: 'EBUSY' })
  expect(fs.readFileSync(target, 'utf8')).toBe('["first"]')
  await allowed.set(['second', true])
  expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual(['first', 'second'])
})

it('keeps a connector off while its switches cannot be read', async () => {
  const switches = new SwitchedOff()
  await switches.set(config, true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => { throw busy() })
  const again = new SwitchedOff()
  expect(again.has(config)).toBe(true)
  await again.set({ ...config, name: 'other' }, true)
  expect(new SwitchedOff().has(config)).toBe(true)
})

it('keeps the schema cache after a temporary read failure and later discovery', async () => {
  const raw = JSON.stringify({ [toolSchemaKey('first')]: [tool] })
  fs.writeFileSync(file(), raw)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => { throw busy() })
  const cache = loadToolSchemaCache()
  cache[toolSchemaKey('second')] = [tool]
  await saveToolSchemaCache(cache)
  expect(onDisk()).toBe(raw)
})

it('refuses to clear a legacy store that could not be read for migration', async () => {
  const raw = '{"mcpServers":[{"name":"original"}],"kept":1}'
  fs.writeFileSync(path.join(profile.root, 'mcp-servers.json'), raw)
  vi.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(busy())
  await expect(getMcpStore().set('mcpServers', [])).rejects.toMatchObject({ code: 'EBUSY' })
  expect(onDisk()).toBe(raw)
  await getMcpStore().set('mcpServers', [])
  expect(JSON.parse(onDisk())).toEqual({ mcpServers: [], kept: 1 })
})
