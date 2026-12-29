// A JSON-RPC frame whose UTF-8 bytes arrive split inside a character must
// decode intact: per-chunk decoding turned Cyrillic into U+FFFD.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { McpServerState, TransportContext } from './context'
import { beginStart, failStart, startReport } from '../start-report'
import { connectStdio, stdioJsonRpc } from './stdio'

const DESCRIPTION = 'Инструмент: проверка — ' + 'ЖЖЖ'.repeat(2000)

// Answers initialize and tools/list; each reply is written in two parts cut
// in the middle of a two-byte character, with a pause between them.
const SERVER = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
const send = (msg) => {
  const bytes = Buffer.from(JSON.stringify(msg) + '\\n', 'utf8')
  let cut = bytes.indexOf(Buffer.from('Ж', 'utf8')) + 1
  if (cut <= 0) cut = bytes.length
  process.stdout.write(bytes.subarray(0, cut))
  setTimeout(() => process.stdout.write(bytes.subarray(cut)), 30)
}
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === undefined) return
  if (msg.method === 'fixture/hold') return
  if (msg.method === 'fixture/exit') process.exit(0)
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {}, serverInfo: { name: 'Сервер Ж', version: '1' } } })
  else if (msg.method === 'tools/list') send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: ${JSON.stringify(DESCRIPTION)}, inputSchema: { type: 'object' } }] } })
  else send({ jsonrpc: '2.0', id: msg.id, result: {} })
})
`

const directories: string[] = []
const states: McpServerState[] = []
afterEach(() => {
  for (const state of states.splice(0)) state.process?.kill()
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true })
})

interface Peer {
  fileName: string
  command: string
  args: (script: string) => string[]
}

const NODE_PEER: Peer = { fileName: 'server.cjs', command: process.execPath, args: (script) => [script] }

async function fixture(scriptText: string, peer: Peer = NODE_PEER) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'stdio-utf8-'))
  directories.push(directory)
  const script = path.join(directory, peer.fileName)
  fs.writeFileSync(script, scriptText)
  const state = {
    config: { id: 's', name: 's', type: 'stdio', command: peer.command, args: peer.args(script), enabled: true },
    status: 'connecting',
    tools: [],
    toolSchemas: new Map(),
    resources: [],
    resourceTemplates: [],
    prompts: [],
    capabilities: {},
    pendingRequests: new Map(),
    nextRequestId: 1,
    inputBuffer: '',
    testLog: [],
  } as unknown as McpServerState
  states.push(state)
  const logs: string[] = []
  const ctx = {
    servers: new Map([['s', state]]),
    appendLog: (_id: string, _level: string, msg: string) => logs.push(msg),
    notifyChanged: () => {},
    onToolsChanged: null,
    handleServerMessage: (_id: string, msg: { id: number }) => {
      const pending = state.pendingRequests.get(msg.id)
      state.pendingRequests.delete(msg.id)
      pending?.resolve(msg)
    },
  } as unknown as TransportContext

  return { ctx, state, logs }
}

it('decodes a JSON-RPC frame split inside a multi-byte character', async () => {
  const { ctx, state, logs } = await fixture(SERVER)
  await connectStdio(ctx, 's')
  expect(state.toolSchemas.get('echo')?.description).toBe(DESCRIPTION)
  expect(logs.join('\n')).toContain('server "Сервер Ж"')
  expect(logs.join('\n')).not.toContain('�')
}, 30_000)

it('reports an unconfigured profile without leaking the setup instructions that follow', async () => {
  const { ctx, state } = await fixture(`
    console.error('[fixture] Стенд demo (test) не настроен.')
    console.error('Open the local profile in your editor.')
    process.exitCode = 1
  `)
  beginStart(state)
  await connectStdio(ctx, 's').catch(error => failStart(state, error))
  const report = startReport(state)
  expect(report.ok).toBe(false)
  expect(report.reason).toContain('Missing configuration.')
  expect(report.reason).not.toMatch(/demo|editor/)
})

it('keeps a healthy stdio server that reports progress to stderr', async () => {
  const { ctx, state, logs } = await fixture("process.stderr.write(('INFO: loading tools\\n').repeat(30))\n" + SERVER)
  await connectStdio(ctx, 's')
  expect(state.toolSchemas.has('echo')).toBe(true)
  expect(logs).toContain('INFO: loading tools')
}, 30_000)

// Answers initialize, then closes its end of the stdin pipe and stays alive.
const CLOSING_NODE_PEER = `
  const fs = require('node:fs')
  const bytes = Buffer.alloc(4096)
  const count = fs.readSync(0, bytes, 0, bytes.length)
  const { id } = JSON.parse(bytes.subarray(0, count))
  fs.closeSync(0)
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { capabilities: {} } }) + '\\n')
  setTimeout(() => process.exit(0), 2500)
`

// The same peer for Windows. Node.js on Windows keeps a handle of its own to
// the stdin pipe, so closing fd 0 there leaves the pipe open and the parent's
// writes keep succeeding; Windows PowerShell (part of every Windows install)
// closes the process's real stdin handle.
const CLOSING_POWERSHELL_PEER = String.raw`
$api = Add-Type -PassThru -Name StdHandle -Namespace Fixture -MemberDefinition '
  [DllImport("kernel32.dll")] public static extern System.IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(System.IntPtr h);'
$id = [regex]::Match([Console]::In.ReadLine(), '"id"\s*:\s*(\d+)').Groups[1].Value
[void]$api::CloseHandle($api::GetStdHandle(-10))
[Console]::Out.WriteLine('{"jsonrpc":"2.0","id":' + $id + ',"result":{"capabilities":{}}}')
[Console]::Out.Flush()
Start-Sleep -Milliseconds 2500
`

const WINDOWS_POWERSHELL: Peer = {
  fileName: 'server.ps1',
  command: path.join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  ),
  args: (script) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
}

it('rejects the handshake when the peer closes its input before tools/list', async () => {
  const { ctx, state, logs } =
    process.platform === 'win32'
      ? await fixture(CLOSING_POWERSHELL_PEER, WINDOWS_POWERSHELL)
      : await fixture(CLOSING_NODE_PEER)
  // The peer accepts just initialize. Skip discovery so a cold PowerShell
  // launch cannot consume its probe deadline before it closes stdin.
  const { type, url, command, args } = state.config
  state.mcpHandshakeOnly = JSON.stringify([type, url, command, args])
  await expect(connectStdio(ctx, 's')).rejects.toThrow(/stdin/i)
  expect(logs.some(line => /stdin/i.test(line))).toBe(true)
  expect(state.pendingRequests.size).toBe(0)
}, 10_000)

it('settles every outstanding request when a connected peer exits', async () => {
  const { ctx, state } = await fixture(SERVER)
  await connectStdio(ctx, 's')
  const pending = stdioJsonRpc(ctx, 's', 'fixture/hold', {})
  const ending = stdioJsonRpc(ctx, 's', 'fixture/exit', {})
  const results = await Promise.allSettled([pending, ending])
  expect(results.map(result => result.status)).toEqual(['rejected', 'rejected'])
  expect(state.pendingRequests.size).toBe(0)
}, 10_000)

it('releases the initialize request when the binary cannot be spawned', async () => {
  const { ctx, state } = await fixture(SERVER)
  state.config.command = path.join(path.dirname(state.config.args![0]!), 'missing-peer.exe')
  await expect(connectStdio(ctx, 's')).rejects.toThrow(/ENOENT/)
  expect(state.pendingRequests.size).toBe(0)
})

it('stops a child that repeatedly reports a failed connection', async () => {
  const { ctx } = await fixture("process.stderr.write(('Error: connect ECONNREFUSED\\n').repeat(30))\n" + SERVER)
  const exit = new Promise<string | undefined>(resolve => {
    ctx.onUnexpectedDisconnect = (_id, _reason, kind) => resolve(kind)
  })
  await expect(connectStdio(ctx, 's')).rejects.toThrow('Circuit breaker')
  expect(await exit).toBe('stderr-flood')
}, 30_000)

it('drains a final tool reply still buffered at peer exit', async () => {
  const { ctx, state } = await fixture(SERVER.replace(
    "if (msg.method === 'fixture/exit') process.exit(0)",
    "if (msg.method === 'fixture/exit') return process.stdout.write(JSON.stringify({ id: msg.id, result: 'last' }) + '\\n', () => process.exit(0))",
  ))
  await connectStdio(ctx, 's')
  const child = state.process!
  child.stdout!.pause()
  child.once('exit', () => child.stdout!.resume())
  await expect(stdioJsonRpc(ctx, 's', 'fixture/exit', {})).resolves.toBe('last')
  expect(state.pendingRequests.size).toBe(0)
}, 15_000)
