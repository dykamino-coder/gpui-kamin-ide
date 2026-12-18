import { testDirectorySync } from '../../../test-support/test-directory.mts'
// End-to-end over the real JSON-RPC transport to test-support/fake-codex.mjs:
// the ChatGPT chat commands /review, /mcp, /skills and /cost send the request
// codex's own TUI sends, and answer with what app-server returned.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CodexRuntime } from './codex-runtime'
import type { CodexHost } from './codex-host'
import { CodexEventNormalizer } from './normalize'
import { costCommand, mcpCommand, reviewCommand, skillsCommand, type CommandTarget } from './app-server-commands'
import { codexChatCommand, undeclaredCodexCommands } from '../pty/session-codex'

const FAKE_CODEX = fileURLToPath(new URL('../../../test-support/fake-codex.mjs', import.meta.url))
const home = testDirectorySync(path.join(os.tmpdir(), 'codex-commands-'))
const runtime = new CodexRuntime({
  home: path.join(home, 'codex-home'),
  command: { command: process.execPath, args: [FAKE_CODEX] },
  env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
  extraEnv: { FAKE_CODEX_LOGGED_IN: '1' },
})
let host: CodexHost
let target: CommandTarget
const rpcCalls = (method: string) =>
  fs
    .readFileSync(path.join(home, 'codex-home', 'fake-state', 'rpc.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { method: string; params?: Record<string, unknown> })
    .filter((record) => record.method === method)

beforeAll(async () => {
  host = await runtime.host()
  const started = await host.rpc.request<{ thread: { id: string } }>('thread/start', { cwd: '/work/project' })
  target = { rpc: host.rpc, threadId: started.thread.id, cwd: '/work/project' }
}, 30_000)
afterAll(async () => {
  await runtime.close()
  try {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 })
  } catch (error) {
    if (process.platform !== 'win32') throw error
  }
}, 30_000)

describe('ChatGPT chat commands through app-server', () => {
  it('every command is declared and has a run; the typed text is the command', () => {
    expect(undeclaredCodexCommands()).toEqual({ declared: [], runs: [] })
    for (const name of ['review', 'mcp', 'skills', 'cost']) expect(codexChatCommand(`/${name}`)).not.toBeNull()
    expect(codexChatCommand('/review the auth module')).toMatchObject({ args: 'the auth module' })
  })

  it('/review runs a review turn on the chat thread and its result is the answer', async () => {
    const events: ReturnType<CodexEventNormalizer['normalize']> = []
    const normalizer = new CodexEventNormalizer(() => 0)
    let done!: () => void
    const completed = new Promise<void>((resolve) => (done = resolve))
    const detach = host.attach(target.threadId!, {
      onNotification: (method, params, at) => {
        events.push(...normalizer.normalize(method, params, at))
        if (method === 'turn/completed') done()
      },
      onGap: () => {},
      onExit: () => {},
    })
    try {
      expect(await reviewCommand(target, '')).toBeUndefined()
      await completed
      expect(rpcCalls('review/start').at(-1)!.params).toMatchObject({
        threadId: target.threadId,
        target: { type: 'uncommittedChanges' },
      })
      expect(events.filter((event) => event.kind === 'message.assistant')).toMatchObject([
        { text: 'review of uncommittedChanges: no issues' },
      ])
    } finally {
      detach()
    }
    await expect(reviewCommand(target, 'check the auth module')).resolves.toBeUndefined()
    expect(rpcCalls('review/start').at(-1)!.params).toMatchObject({
      target: { type: 'custom', instructions: 'check the auth module' },
    })
  })

  it('/mcp lists each server with its state and tools', async () => {
    expect(await mcpCommand(target)).toBe(
      [
        'MCP servers of this chat:',
        '• bridge — status unknown, 2 tools',
        '• broken — failed, tools unavailable: spawn ENOENT',
      ].join('\n'),
    )
    expect(rpcCalls('mcpServerStatus/list').at(-1)!.params).toMatchObject({ threadId: target.threadId })
  })

  it("/skills lists the chat folder's skills and the ones that failed to load", async () => {
    const answer = await skillsCommand(target)
    expect(answer).toContain('• lint — Lint the project')
    expect(answer).toContain('• old (disabled) — Retired')
    expect(answer).toContain('/work/project/.codex/skills/bad/SKILL.md: missing name')
    expect(rpcCalls('skills/list').at(-1)!.params).toEqual({ cwds: ['/work/project'] })
  })

  it("/cost shows codex's estimate for this conversation, or says there is none", async () => {
    expect(await costCommand(target)).toBe(
      [
        'Estimated cost of this conversation: $0.13 (2.50 credits)',
        '• gpt-fake medium: 1,200 input (200 cached), 300 output tokens',
      ].join('\n'),
    )
    expect(rpcCalls('account/usage/read').at(-1)!.params).toEqual({ threadId: target.threadId })
    expect(await costCommand({ ...target, threadId: 'unknown-thread' })).toBe(
      'ChatGPT gives no usage estimate for this conversation.',
    )
    expect(await costCommand({ ...target, threadId: null })).toContain('send a message first')
  })
})
