import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectPluginStdio, incompleteInstall } from './plugin-bootstrap'
import { connectStdio } from './transports/stdio'
import type { McpServerState, TransportContext } from './transports/context'

vi.mock('./transports/stdio', () => ({ connectStdio: vi.fn() }))
vi.mock('./connection-lifecycle', () => ({ teardownServer: vi.fn() }))

let home: string
let state: McpServerState
let modules: string
beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-bootstrap-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  const root = path.join(home, '.kbridge', 'plugins', 'cache', 'test', 'fixture', 'cache-' + randomUUID())
  modules = path.join(root, 'node_modules')
  await fs.mkdir(modules, { recursive: true })
  for (const file of ['boot.cjs', 'boot-logic.cjs', 'package-lock.json', 'package.json', '.mcp.json'])
    await fs.writeFile(path.join(root, file), '{}')
  state = {
    config: {
      sourceType: 'plugin', pluginName: 'fixture', marketplace: 'test', sourcePath: path.join(root, '.mcp.json'),
      command: 'node', args: [path.join(root, 'boot.cjs')],
    },
    process: { exitCode: 1 },
    permanentFailure: "Cannot find module '" + path.join(modules, 'fixture', 'missing.js') + "'",
  } as unknown as McpServerState
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.mocked(connectStdio).mockReset()
  await fs.rm(home, { recursive: true, force: true })
})

it('preserves the damaged directory and retries the existing bootstrap just once', async () => {
  const ctx = { servers: new Map([['test', state]]), notifyChanged: vi.fn(), appendLog: vi.fn() } as unknown as TransportContext
  vi.mocked(connectStdio).mockRejectedValue(new Error('fixture failure'))
  await expect(connectPluginStdio(ctx, 'test', new AbortController().signal)).rejects.toThrow('fixture failure')
  expect(connectStdio).toHaveBeenCalledTimes(2)
  const names = await fs.readdir(path.dirname(modules))
  expect(names.filter(n => n.startsWith('node_modules.incomplete-'))).toHaveLength(1)
  expect(names).not.toContain('node_modules')
})

it('recognizes a managed copy beside a locally modified cache', async () => {
  const original = path.dirname(modules)
  const sibling = path.join(path.dirname(original), 'cache-' + 'a'.repeat(36) + '-1')
  await fs.rename(original, sibling)
  state.config.args = [path.join(sibling, 'boot.cjs')]
  state.config.sourcePath = path.join(sibling, '.mcp.json')
  const missing = path.join(sibling, 'node_modules', 'fixture', 'missing.js')
  state.permanentFailure = "Cannot find module '" + missing + "'"
  expect(await incompleteInstall(state)).toBe(path.join(sibling, 'node_modules'))
})

it('leaves project servers and completed installs alone', async () => {
  expect(await incompleteInstall(state)).toBe(modules)
  const failure = state.permanentFailure
  state.permanentFailure = "Cannot find module '" + path.join(home, 'elsewhere.js') + "'"
  expect(await incompleteInstall(state)).toBeUndefined()
  state.permanentFailure = failure
  state.config.sourceType = 'project'
  expect(await incompleteInstall(state)).toBeUndefined()
  state.config.sourceType = 'plugin'
  await fs.writeFile(path.join(modules, '.package-lock.json'), '{}')
  expect(await incompleteInstall(state)).toBeUndefined()
})
