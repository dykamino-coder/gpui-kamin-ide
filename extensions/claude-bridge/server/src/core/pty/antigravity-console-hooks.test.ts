import { testDirectorySync } from '../../../test-support/test-directory.mts'
// The dashboard's Antigravity console is agy in the server's shared home, next
// to the chats. agy runs the hooks of that home (~/.gemini/config/hooks.json),
// where Bridge puts its relays for the chats. The console is no Bridge session:
// its process carries no session base or relay credential. Before, the
// PreToolUse relay failed there as for an unreachable Bridge and denied every
// tool call of the console while chats existed. Codex keeps Bridge's session
// plumbing out of its home (thread requests) and Claude's chats carry theirs in
// --settings, so their consoles never ran it; the same holds now for agy.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOOK_RELAY_TOKEN_ENV } from '../hooks/command-relay'
import { terminalEnv } from '../server/terminal-env'
import { AGY_HOOK_BASE_ENV, ANTIGRAVITY_HOME_ENV } from './antigravity-home'

let root: string
beforeEach(() => {
  root = testDirectorySync(path.join(os.tmpdir(), 'agy-console-'))
  vi.resetModules()
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

/** The command agy runs for `event` from the shared home's hooks.json. */
function relayOf(home: string, event: string): string[] {
  const hooks = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), 'utf8')).bridge
  const entry = hooks[event][0]
  const command: string = (entry.hooks?.[0] ?? entry).command
  return [...command.matchAll(/"([^"]+)"/g)].map((match) => match[1]!)
}

function run(argv: string[], env: NodeJS.ProcessEnv, input: string) {
  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('error', reject)
    child.on('close', (code) => resolve({ stdout, stderr, code }))
    child.stdin.end(input)
  })
}

describe("Antigravity console next to the chats in the server's home", () => {
  const toolCall = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'run_command', tool_input: {} })

  it('lets the console run tools: the chat relays pass for a process that is no session', async () => {
    const home = path.join(root, 'antigravity')
    const { prepareAntigravityHome } = await import('./antigravity-home')
    prepareAntigravityHome(home)
    // What the console's agy gets (server/terminal.ts: terminalEnv).
    const env = terminalEnv({ ...process.env, [ANTIGRAVITY_HOME_ENV]: home }, path.join(root, 'codex'), () => {})
    delete env[AGY_HOOK_BASE_ENV]
    delete env[HOOK_RELAY_TOKEN_ENV]
    const result = await run(relayOf(home, 'PreToolUse'), env, toolCall)
    expect(result).toEqual({ stdout: '', stderr: '', code: 0 })
  })

  it('still refuses a chat tool call when its Bridge cannot answer', async () => {
    const home = path.join(root, 'antigravity')
    const { prepareAntigravityHome } = await import('./antigravity-home')
    prepareAntigravityHome(home)
    const env = {
      ...process.env,
      [AGY_HOOK_BASE_ENV]: 'http://127.0.0.1:1/api/hooks/chat',
      [HOOK_RELAY_TOKEN_ENV]: 'relay-credential',
    }
    const result = await run(relayOf(home, 'PreToolUse'), env, toolCall)
    expect(JSON.parse(result.stdout)).toEqual({ decision: 'deny', reason: 'Bridge hook unavailable' })
  })
})
