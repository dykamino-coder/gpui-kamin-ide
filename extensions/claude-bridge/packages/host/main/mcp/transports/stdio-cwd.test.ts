// INC-2026-0108: the directory a stdio MCP server starts in, observed from the
// real child started by the real transport. Without a configured directory the
// child used to inherit the extension host's directory (the application
// directory of the installed app).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import type { ExternalMcpServerConfig } from '../../../shared/types'
import { discoverProjectScopes } from '../project-scope'
import { connecting, tempDir } from './connecting.test-support'
import { connectStdio } from './stdio'

// Reports its own working directory as the server name of `initialize`.
const SERVER = `
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.id === undefined) return
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {}, serverInfo: { name: 'cwd=' + process.cwd(), version: '1' } } })
  else if (msg.method === 'tools/list') send({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } })
  else send({ jsonrpc: '2.0', id: msg.id, result: {} })
})
rl.on('close', () => process.exit(0))
`

function serverScript(): string {
  const script = path.join(tempDir('stdio-cwd-bin-'), 'server.cjs')
  fs.writeFileSync(script, SERVER)
  return script
}

/** Starts the server through `connectStdio` and returns the directory it reported. */
async function startedIn(config: ExternalMcpServerConfig): Promise<string> {
  const { ctx, logs } = connecting(config)
  await connectStdio(ctx, config.id)
  const line = logs.find((entry) => entry.includes('server "cwd='))
  const reported = line?.match(/server "cwd=(.*)" v1/)?.[1]
  if (!reported) throw new Error(`no cwd reported: ${logs.join('\n')}`)
  return fs.realpathSync(reported)
}

function stdioConfig(script: string, extra: Partial<ExternalMcpServerConfig> = {}): ExternalMcpServerConfig {
  return {
    id: 's',
    name: 's',
    type: 'stdio',
    command: process.execPath,
    args: [script],
    enabled: true,
    ...extra,
  }
}

it('starts a server with a configured directory in that directory', async () => {
  const configured = tempDir('stdio-cwd-configured-')
  const project = tempDir('stdio-cwd-ignored-project-')
  expect(await startedIn(stdioConfig(serverScript(), { workingDirectory: configured, projectRoot: project }))).toBe(configured)
}, 30_000)

it('starts a server declared by a project .mcp.json in the project root', async () => {
  const project = tempDir('stdio-cwd-project-')
  const script = serverScript()
  fs.writeFileSync(path.join(project, '.mcp.json'), JSON.stringify({
    mcpServers: { local: { command: process.execPath, args: [script] } },
  }))
  const config = (await discoverProjectScopes([project])).get(project)?.[0]
  expect(config?.projectRoot).toBe(project)
  expect(await startedIn(config!)).toBe(project)
}, 30_000)

it('starts a user-level server in the home directory, not the host directory', async () => {
  const home = fs.realpathSync(os.homedir())
  expect(fs.realpathSync(process.cwd())).not.toBe(home)
  expect(await startedIn(stdioConfig(serverScript()))).toBe(home)
}, 30_000)

it('skips a configured directory that does not exist', async () => {
  const project = tempDir('stdio-cwd-fallback-')
  const missing = path.join(project, 'gone')
  expect(await startedIn(stdioConfig(serverScript(), { workingDirectory: missing, projectRoot: project }))).toBe(project)
}, 30_000)

it('does not start the server of a project that has disappeared in another directory', async () => {
  const missing = path.join(tempDir('stdio-cwd-missing-project-'), 'gone')
  await expect(startedIn(stdioConfig(serverScript(), { projectRoot: missing }))).rejects.toThrow(`The folder ${missing} is not there`)
}, 30_000)

it('skips a configured path that is a file', async () => {
  const project = tempDir('stdio-cwd-file-')
  const script = serverScript()
  expect(await startedIn(stdioConfig(script, { workingDirectory: script, projectRoot: project }))).toBe(project)
}, 30_000)
