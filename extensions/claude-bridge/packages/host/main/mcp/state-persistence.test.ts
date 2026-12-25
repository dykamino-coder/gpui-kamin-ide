import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ExternalMcpServerConfig } from '../../shared/types'
import { LazyTools, mcpConnectionFingerprint } from './lazy-tools'
import { loadToolSchemaCache, saveToolSchemaCache, toolSchemaKey } from './state-persistence'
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

it('loads healthy connectors and drops an entire partial or empty catalog for cold discovery', () => {
  const [healthy, partial] = [toolSchemaKey('healthy'), toolSchemaKey('partial')]
  fs.writeFileSync(file(), JSON.stringify({ [healthy]: [tool], missing: null, [partial]: [tool, {}], empty: [], invalid: [{ ...tool, inputSchema: [] }] }))
  expect(loadToolSchemaCache()).toEqual({ [healthy]: [tool] })
})

it('keeps the tools of a connector without its env, for this user alone', () => {
  const tools = new LazyTools()
  tools.harvest([{ ...stopped, status: 'connected', toolSchemas: new Map([['lookup', tool]]) } as unknown as McpServerState])
  expect(onDisk()).toContain('lookup')
  expect(onDisk()).not.toContain('secret-value')
  if (process.platform !== 'win32') expect(mode()).toBe(0o600)
  expect(new LazyTools().of(stopped)).toEqual([tool])
})

it('takes the env out of a file of an earlier version at the first read, and keeps the tools', () => {
  fs.writeFileSync(file(), JSON.stringify({ [mcpConnectionFingerprint(config)]: [tool], [`${mcpConnectionFingerprint(config)}2`]: [] }), { mode: 0o644 })
  fs.writeFileSync(`${file()}.tmp`, 'secret-value, from a write that was cut off')
  const tools = new LazyTools()
  expect(onDisk()).not.toContain('secret-value')
  if (process.platform !== 'win32') expect(mode()).toBe(0o600)
  expect(tools.of(stopped)).toEqual([tool])
  expect(tools.canWait(stopped)).toBe(true)
})

it('does not write a file that is right already', () => {
  saveToolSchemaCache({ [toolSchemaKey('a')]: [tool] })
  const rename = vi.spyOn(fs, 'renameSync')
  loadToolSchemaCache()
  expect(rename).not.toHaveBeenCalled()
})

it('leaves nothing of a file that cannot be read', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  fs.writeFileSync(file(), '{"secret-value')
  expect(loadToolSchemaCache()).toEqual({})
  expect(onDisk()).toBe('')
  expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-value')
})
