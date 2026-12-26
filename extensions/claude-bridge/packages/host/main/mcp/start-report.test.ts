// PP-3: each MCP server's start says which stage it reached and why it stopped there.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { McpServerState, TransportContext } from './transports/context'
import { connectStdio } from './transports/stdio'
import { beginStart, failStart, reachStage, startReport } from './start-report'

const directories: string[] = []
const states: McpServerState[] = []
afterEach(() => {
  for (const state of states.splice(0)) state.process?.kill()
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true })
})

const ANSWERS = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === undefined) return
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: {} } })
  else if (msg.method === 'tools/list') TOOLS
  else send({ jsonrpc: '2.0', id: msg.id, result: {} })
})
`
const SECRET = 'SYNTHETIC-ENV-SECRET-4410'

/** Connects a server the way the manager does (start, connect, fail) and returns its report. */
async function start(command: string, script?: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-start-'))
  directories.push(directory)
  const file = path.join(directory, 'server.cjs')
  if (script) fs.writeFileSync(file, script)
  const state = {
    config: { id: 'k', name: 'kaiten', type: 'stdio', command, args: script ? [file] : [], env: { TOKEN: SECRET }, enabled: true, pluginId: 'kaiten@corp' },
    status: 'connecting', tools: [], toolSchemas: new Map(), resources: [], resourceTemplates: [], prompts: [],
    capabilities: {}, pendingRequests: new Map(), nextRequestId: 1, inputBuffer: '', testLog: [],
  } as unknown as McpServerState
  states.push(state)
  const ctx = {
    servers: new Map([['k', state]]),
    appendLog: () => {}, notifyChanged: () => {}, onToolsChanged: null,
    handleServerMessage: (_id: string, msg: { id: number }) => {
      const pending = state.pendingRequests.get(msg.id)
      state.pendingRequests.delete(msg.id)
      pending?.resolve(msg)
    },
  } as unknown as TransportContext
  beginStart(state)
  try {
    await connectStdio(ctx, 'k')
    state.status = 'connected'
    reachStage(state, 'ready')
  } catch (error) {
    state.status = 'error'
    failStart(state, error)
  }
  const report = startReport(state)
  expect(JSON.stringify(report)).not.toContain(SECRET)
  return report
}

it('names a command that does not exist at the spawn stage', async () => {
  const report = await start(path.join(os.tmpdir(), 'no-such-mcp-server-xyz'))
  expect(report).toMatchObject({ id: 'k', name: 'kaiten', pluginId: 'kaiten@corp', stage: 'spawn', ok: false, tools: 0 })
  expect(report.reason).toMatch(/ENOENT/)
})

it('names a server that dies of a missing dependency before initialize, with its last stderr line', async () => {
  const script = `console.error("Error: Cannot find module 'zod'"); process.exit(1)`
  const report = await start(process.execPath, script)
  expect(report).toMatchObject({ stage: 'initialize', ok: false })
  expect(report.reason).toContain("Cannot find module 'zod'")
})

it('keeps a missing profile diagnosis instead of trailing setup instructions', async () => {
  const report = await start(process.execPath, `console.error('Configuration file not found: private.env')
    console.error('Setup instructions follow'); process.exitCode = 1`)
  expect(report.reason).toContain('Missing configuration')
  expect(report.reason).not.toMatch(/private\.env|Setup instructions/)
})

it('names a tools/list failure at the tools stage', async () => {
  const report = await start(process.execPath, ANSWERS.replace('TOOLS', `send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'index not built' } })`))
  expect(report).toMatchObject({ stage: 'tools', ok: false })
  expect(report.reason).toContain('index not built')
})

it('reports a started server as ready with its tool count, zero included', async () => {
  const two = await start(process.execPath, ANSWERS.replace('TOOLS', `send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'a', inputSchema: {} }, { name: 'b', inputSchema: {} }] } })`))
  expect(two).toEqual({ id: 'k', name: 'kaiten', pluginId: 'kaiten@corp', stage: 'ready', ok: true, tools: 2 })
  const none = await start(process.execPath, ANSWERS.replace('TOOLS', `send({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } })`))
  expect(none).toMatchObject({ stage: 'ready', ok: true, tools: 0 })
})
