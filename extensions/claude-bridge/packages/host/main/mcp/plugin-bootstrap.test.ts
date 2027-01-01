import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connectPluginStdio, incompleteInstall } from './plugin-bootstrap'
import * as transport from './transports/stdio'
import type { McpServerState, TransportContext } from './transports/context'
import { heldOnce } from '../../held-file.test-support'


vi.mock('./oauth-store', () => ({ loadTokens: () => null }))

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
    nextRequestId: 1, pendingRequests: new Map(), toolSchemas: new Map(),
    permanentFailure: "Cannot find module '" + path.join(modules, 'fixture', 'missing.js') + "'",
  } as unknown as McpServerState
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(home, { recursive: true, force: true })
})

it('preserves the damaged directory and retries the existing bootstrap just once', async () => {
  const ctx = { servers: new Map([['test', state]]), notifyChanged: vi.fn(), appendLog: vi.fn() } as unknown as TransportContext
  const connectStdio = vi.spyOn(transport, 'connectStdio').mockRejectedValue(Object.assign(new Error('fixture failure'), { exitCode: 1 }))
  await expect(connectPluginStdio(ctx, 'test', new AbortController().signal)).rejects.toThrow('fixture failure')
  expect(connectStdio).toHaveBeenCalledTimes(2)
  const names = await fs.readdir(path.dirname(modules))
  expect(names.filter(n => n.startsWith('node_modules.incomplete-'))).toHaveLength(1)
  expect(names).not.toContain('node_modules')
})

it('waits for the program that still has the damaged directory open', async () => {
  const ctx = { servers: new Map([['test', state]]), notifyChanged: vi.fn(), appendLog: vi.fn() } as unknown as TransportContext
  const connectStdio = vi.spyOn(transport, 'connectStdio')
    .mockRejectedValueOnce(Object.assign(new Error('fixture failure'), { exitCode: 1 })).mockResolvedValue()
  const held = heldOnce('rename')
  await connectPluginStdio(ctx, 'test', new AbortController().signal)
  expect([held(), connectStdio.mock.calls.length]).toEqual([1, 2])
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

it.each([false, true])('recovers missing dependencies after real launcher exit (late stdin error %s)', async lateError => {
  const root = path.dirname(modules)
  state.permanentFailure = undefined
  await fs.writeFile(path.join(root, 'boot.cjs'), `
    const fs = require('node:fs')
    const path = require('node:path')
    const modules = path.join(__dirname, 'node_modules')
    if (fs.existsSync(modules)) {
      console.error("Cannot find module '" + path.join(modules, 'fixture', 'missing.js') + "'")
      process.exitCode = 1
    } else {
      fs.mkdirSync(modules)
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method } = JSON.parse(line)
        if (id === undefined) return
        const result = method === 'tools/list' ? { tools: [{ name: 'ready' }] } : { capabilities: {} }
        console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
      })
    }
  `)
  const ctx = {
    servers: new Map([['test', state]]), notifyChanged: vi.fn(), appendLog: vi.fn(),
    handleServerMessage: (_: string, msg: { id: number }) => {
      const pending = state.pendingRequests.get(msg.id)
      state.pendingRequests.delete(msg.id)
      pending?.resolve(msg)
    },
  } as unknown as TransportContext
  try {
    const connecting = connectPluginStdio(ctx, 'test', new AbortController().signal)
    const first = state.process!
    if (lateError) first.prependOnceListener('exit', () => first.stdin!.emit('error', new Error('late EPIPE')))
    await connecting
    expect(state.tools).toEqual(['ready'])
    const names = await fs.readdir(root)
    expect(names.filter(n => n.startsWith('node_modules.incomplete-'))).toHaveLength(1)
    expect(names).toContain('node_modules')
  } finally {
    const child = state.process
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => {
        child.once('close', () => resolve())
        child.kill()
      })
    }
  }
}, 30_000)
