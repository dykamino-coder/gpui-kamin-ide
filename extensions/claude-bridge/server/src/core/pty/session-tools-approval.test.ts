import { testDirectorySync } from '../../../test-support/test-directory.mts'
// The Bridge tools reach Claude as the session's project .mcp.json server. The
// CLI connects such a server only once it is approved, and it keeps the answer
// in .claude/settings.local.json, a file every Bridge launch rewrites. A chat
// relaunched in Manual mode (no startup responder) therefore lost every Bridge
// tool. Every launch has to carry the approval itself.
import 'reflect-metadata'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const roots = vi.hoisted(() => ({ home: '', sync: '' }))
vi.mock('os', async (original) => {
  const actual = await original<typeof import('os')>()
  const mocked = { ...actual, homedir: () => roots.home }
  return { ...mocked, default: mocked }
})
vi.mock('../sync/storage', () => ({
  getUserSyncDir: () => roots.sync,
  getProjectSyncDir: () => roots.sync,
}))

import { writeSessionSettings } from './session-settings'

let root = ''
let settingsDir = ''
const localFile = () => path.join(settingsDir, '.claude', 'settings.local.json')
const projectServers = () =>
  Object.keys(JSON.parse(fs.readFileSync(path.join(settingsDir, '.mcp.json'), 'utf8')).mcpServers)

beforeEach(() => {
  root = testDirectorySync(path.join(process.env.TMPDIR || '/tmp', 'bridge-tools-approval-'))
  roots.home = path.join(root, 'home')
  roots.sync = path.join(root, 'sync')
  settingsDir = path.join(root, 'session')
  fs.mkdirSync(roots.home, { recursive: true })
  fs.mkdirSync(settingsDir, { recursive: true })
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('Bridge tools approval', () => {
  it('every launch approves the Bridge tools server itself, not through an answer the relaunch erased', () => {
    const first = JSON.parse(writeSessionSettings('first-run', settingsDir, 'synthetic-mcp-token'))
    expect(first.enabledMcpjsonServers).toEqual(projectServers())

    // The CLI recorded the user's (or the responder's) answer to its dialog.
    fs.writeFileSync(localFile(), JSON.stringify({ enabledMcpjsonServers: projectServers() }))
    // A permission-mode change relaunches the CLI in the same folder.
    const relaunch = JSON.parse(writeSessionSettings('relaunch', settingsDir, 'synthetic-mcp-token'))
    expect(JSON.parse(fs.readFileSync(localFile(), 'utf8'))).not.toHaveProperty('enabledMcpjsonServers')
    expect(relaunch.enabledMcpjsonServers).toEqual(projectServers())
  })

  it("keeps the account's claude.ai connectors out of the chat, as flag settings no profile can override", () => {
    // Live on the stand: the first ToolSearch of a chat loaded the account's
    // claude.ai connector tools and rewrote 12-19k tokens of prompt cache.
    const flags = JSON.parse(writeSessionSettings('connectors', settingsDir, 'synthetic-mcp-token'))
    expect(flags.disableClaudeAiConnectors).toBe(true)
  })

  it('a question waiting for the person is not cut off by the CLI idle limit for silent calls', () => {
    // Claude CLI 2.1.336 aborted AskUserQuestion after "no response or progress
    // for 300s" (live, on the stand); its idle limit is the larger of 300 s and
    // the server's own `timeout`.
    writeSessionSettings('idle', settingsDir, 'synthetic-mcp-token')
    const server = JSON.parse(fs.readFileSync(path.join(settingsDir, '.mcp.json'), 'utf8')).mcpServers['user-tools']
    const env = JSON.parse(fs.readFileSync(localFile(), 'utf8')).env
    expect(server.timeout).toBe(Number(env.MCP_TOOL_TIMEOUT))
    expect(server.timeout).toBeGreaterThan(24 * 3_600_000)
  })
})
