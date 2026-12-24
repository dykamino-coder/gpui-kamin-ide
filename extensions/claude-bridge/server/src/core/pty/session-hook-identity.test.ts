// Настройки беседы общие для resume, но адреса hooks принадлежат одному CLI.
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  root: '',
  sync: '',
  effort: null as { effort: string; timestamp: string } | null,
  spawn: vi.fn((_cmd: string, _args: string[], _options: { env: Record<string, string> }) => ({
    pid: 1,
    onData: vi.fn(() => ({ dispose() {} })),
    onExit: vi.fn((_callback: (event: { exitCode: number }) => void) => ({ dispose() {} })),
    kill() {},
  })),
  streaming: vi.fn(async () => ({ enabled: false })),
}))
vi.mock('node-pty', () => ({ spawn: h.spawn }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => path.join(h.root, 'data') }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: () => h.sync,
  getProjectSyncDir: () => h.sync,
}))
vi.mock('./mcp-tasks', () => ({
  mcpIdentity: async () => ({ id: 'durable-endpoint', token: 'durable-credential' }),
  startMcpTaskDelivery: vi.fn(),
  settleMcpTask: vi.fn(async () => false),
  cancelEndedSessionTasks: vi.fn(async () => undefined),
  mcpTasks: { hasWorkingOwner: () => false },
}))
vi.mock('./session-resume-helpers', () => ({
  findOrRecreateSettingsDir: () => path.join(h.root, 'conversation'),
  xbasename: (s: string) => path.basename(s),
  repairTranscriptForResume: vi.fn(),
  resolveNewestInChain: () => null,
  lastModelEntryForResume: () => null,
  lastEffortEntryForResume: () => h.effort,
}))
vi.mock('./jsonl-watcher', () => ({
  JsonlWatcher: class {
    start = vi.fn()
    stop = vi.fn()
  },
}))
vi.mock('./session-statusline', () => ({
  writeStatusLineScript: () => ({ type: 'command', command: 'true' }),
  watchSessionStatusLine: vi.fn(),
}))
vi.mock('./session-io', () => ({
  sendToClient: vi.fn(),
  trySendToClient: vi.fn(() => 'sent'),
  writeInputToSession: vi.fn(),
  submitTextToSession: vi.fn(),
  resizeSessionTerminal: vi.fn(),
  attachStartupAutoResponder: vi.fn(),
  attachOutputDebounce: vi.fn(),
  clearInputThrottle: vi.fn(),
  closeTerminalQueue: vi.fn(),
}))
vi.mock('../proxy/streaming-settings', () => ({ getStreamingSettings: h.streaming }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
vi.mock('./transcript-archive', () => ({ archiveTranscriptForSession: vi.fn(), dropArchivedTranscript: vi.fn() }))
vi.mock('../hooks/dispatcher', () => ({
  cancelSessionLocalExecs: vi.fn(),
  dispatchHook: vi.fn(async () => ({ stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 1 })),
}))

let core: typeof import('./session-core')
let clearHooks: typeof import('../hooks/registry').clearSession
let app: ReturnType<typeof import('../hooks/routes').createHooksRoutes>
const socket = { readyState: 1, send: vi.fn() } as any
const conversation = '00000000-0000-4000-8000-000000000001'
const sibling = '00000000-0000-4000-8000-000000000002'
beforeEach(async () => {
  vi.resetModules()
  h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-hook-identity-'))
  h.sync = path.join(h.root, 'sync')
  vi.stubEnv('HOME', h.root)
  vi.stubEnv('USERPROFILE', h.root)
  vi.stubEnv('BRIDGE_LIFECYCLE_LOG_DIR', path.join(h.root, 'journal'))
  h.spawn.mockClear()
  h.effort = null
  h.streaming.mockReset().mockResolvedValue({ enabled: false })
  fs.mkdirSync(h.sync)
  fs.writeFileSync(
    path.join(h.sync, 'settings.json'),
    JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: 'mcp__user-tools__Grep', hooks: [{ type: 'command', command: 'guard' }] }],
        PostToolUse: [{ matcher: 'mcp__user-tools__Grep', hooks: [{ type: 'command', command: 'notify' }] }],
      },
    }),
  )
  core = await import('./session-core')
  clearHooks = (await import('../hooks/registry')).clearSession
  app = (await import('../hooks/routes')).createHooksRoutes()
})

afterEach(() => {
  for (const id of core.sessions.keys()) clearHooks(id)
  core.sessions.clear()
  vi.unstubAllEnvs()
  fs.rmSync(h.root, { recursive: true, force: true })
})

function launchHooks(call: (typeof h.spawn.mock.calls)[number]) {
  const flags = call[1][call[1].indexOf('--settings') + 1]!
  const chat = path.join(h.root, 'conversation', '.claude', 'settings.json')
  // Свои хуки Bridge процесс получает с запуском, хуки клиента читает из общего файла папки, когда бы его ни переписали.
  const [own, client] = [flags, chat].map((file) => JSON.parse(fs.readFileSync(file, 'utf8')).hooks)
  return { ...client, ...own } as Record<string, Array<{ hooks: Array<{ args: string[]; url?: string }> }>>
}

it('preserves the startup CLI home when settings override HOME for hook children', async () => {
  fs.writeFileSync(path.join(h.sync, 'settings.json'), JSON.stringify({ env: { HOME: '/settings-home' } }))
  await core.createSession(socket, 'synthetic', 'owner', { resumeConversationId: conversation, bearerHash: 'owner' })
  expect(h.spawn.mock.calls[0]![2].env.CLAUDE_BRIDGE_BASH_HOME).toBe(h.root)
})

async function hookStatus(call: (typeof h.spawn.mock.calls)[number], event: string, token?: string) {
  // Per-tool events reach the CLI as native http hooks, the rest as a relay.
  const hook = launchHooks(call)[event]![0]!.hooks[0]!
  const url = hook.url ?? JSON.parse(hook.args[1]!.match(/request\(("[^" ]+")/)![1]!)
  return (
    await app.request(
      new Request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bridge-Hook-Relay': hook.url ? 'http' : 'command',
          Authorization: `Bearer ${token ?? call[2].env.CLAUDE_BRIDGE_HOOK_TOKEN}`,
        },
        body: JSON.stringify({ hook_event_name: event, tool_name: 'mcp__user-tools__Grep' }),
      }),
    )
  ).status
}

it('keeps overlapping resumes bound to their own session across shared settings rewrites', async () => {
  let release!: () => void
  let reached!: () => void
  const paused = new Promise<void>((resolve) => {
    reached = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  h.streaming.mockImplementationOnce(async () => {
    reached()
    await gate
    return { enabled: false }
  })
  const first = core.createSession(socket, 'synthetic', 'owner', {
    resumeConversationId: conversation,
    bearerHash: 'owner',
  })
  await paused
  try {
    await core.createSession(socket, 'synthetic', 'owner', { resumeConversationId: sibling, bearerHash: 'owner' })
  } finally {
    release()
  }
  await first
  expect(h.spawn).toHaveBeenCalledTimes(2)
  for (const call of h.spawn.mock.calls) {
    for (const event of ['PreToolUse', 'PostToolUse']) {
      expect(await hookStatus(call, event)).toBe(200)
      expect(await hookStatus(call, event, 'wrong-credential')).toBe(404)
    }
    expect(JSON.stringify(launchHooks(call))).not.toContain(call[2].env.CLAUDE_BRIDGE_HOOK_TOKEN)
  }
  // Each credential reached its own session: the same hook ran once in each of them, per event.
  const { dispatchHook } = await import('../hooks/dispatcher')
  const ran = vi.mocked(dispatchHook).mock.calls.map(([session]) => session)
  expect(ran).toEqual([...core.sessions.keys()].flatMap((id) => [id, id]))
})

it('keeps a running CLI bound to its hooks after a later resume rewrites persisted settings', async () => {
  const projectFile = path.join(h.root, 'conversation', '.claude', 'settings.json')
  fs.mkdirSync(path.dirname(projectFile), { recursive: true })
  fs.writeFileSync(
    projectFile,
    JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'stale-relay' }] }] } }),
  )
  const config = { resumeConversationId: conversation, bearerHash: 'owner' }
  await core.createSession(socket, 'synthetic', 'owner', config)
  const firstLaunch = h.spawn.mock.calls[0]!
  await core.createSession(socket, 'synthetic', 'owner', { ...config, resumeConversationId: sibling })
  expect(await hookStatus(firstLaunch, 'PreToolUse')).toBe(200)
  const project = JSON.parse(fs.readFileSync(projectFile, 'utf8'))
  expect(JSON.stringify(project.hooks)).not.toContain('stale-relay')
  expect(project.permissions.deny).toContain('Grep')
  expect(project.statusLine).toEqual({ type: 'command', command: 'true' })
})

it('removes only the exiting CLI settings file, preserving the other resumed process', async () => {
  const config = { resumeConversationId: conversation, bearerHash: 'owner' }
  await core.createSession(socket, 'synthetic', 'owner', config)
  await core.createSession(socket, 'synthetic', 'owner', { ...config, resumeConversationId: sibling })
  const first = h.spawn.mock.calls[0]!
  const second = h.spawn.mock.calls[1]!
  const firstFile = first[1][first[1].indexOf('--settings') + 1]!
  const secondFile = second[1][second[1].indexOf('--settings') + 1]!
  expect(firstFile).not.toBe(secondFile)
  for (const [exited] of h.spawn.mock.results[0]!.value.onExit.mock.calls) exited({ exitCode: 0 })
  expect(fs.existsSync(firstFile)).toBe(false)
  expect(fs.existsSync(secondFile)).toBe(true)
  expect(await hookStatus(second, 'PreToolUse')).toBe(200)
})

it('removes a failed launch snapshot without touching another CLI in the reused directory', async () => {
  const settingsDir = path.join(h.root, 'conversation')
  const config = { reuseSettingsDir: settingsDir, bearerHash: 'owner' }
  await core.createSession(socket, 'synthetic', 'owner', config)
  const before = fs.readdirSync(settingsDir).filter((name) => name.startsWith('.bridge-hooks-'))
  h.spawn.mockImplementationOnce(() => {
    throw new Error('synthetic spawn failure')
  })
  await expect(core.createSession(socket, 'synthetic', 'owner', config)).rejects.toThrow('synthetic spawn failure')
  expect(fs.readdirSync(settingsDir).filter((name) => name.startsWith('.bridge-hooks-'))).toEqual(before)
  expect(await hookStatus(h.spawn.mock.calls[0]!, 'PreToolUse')).toBe(200)
})

it('hands the auto-compact policy to the spawned CLI at the --settings level', async () => {
  // A profile value (here the old 380k, in the server env the PTY inherits and
  // in a stale local file) must not decide compaction. CLI 2.1.322 order:
  // policy > --settings > local > project > user settings > process env.
  vi.stubEnv('CLAUDE_CODE_AUTO_COMPACT_WINDOW', '380k')
  const settingsDir = path.join(h.root, 'conversation')
  fs.mkdirSync(path.join(settingsDir, '.claude'), { recursive: true })
  fs.writeFileSync(
    path.join(settingsDir, '.claude', 'settings.local.json'),
    JSON.stringify({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '380k' } }),
  )
  await core.createSession(socket, 'synthetic', 'owner', { resumeConversationId: conversation, bearerHash: 'owner' })
  const call = h.spawn.mock.calls[0]!
  const file = call[1][call[1].indexOf('--settings') + 1]!
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).env).toEqual({
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: '600k',
    CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '86.2069',
  })
  // The regenerated local file no longer carries a competing value.
  const local = JSON.parse(fs.readFileSync(path.join(settingsDir, '.claude', 'settings.local.json'), 'utf8'))
  expect(local.env).not.toHaveProperty('CLAUDE_CODE_AUTO_COMPACT_WINDOW')
})
it('passes large native hook declarations through a file instead of an oversized argv value', async () => {
  fs.writeFileSync(
    path.join(h.sync, 'settings.json'),
    JSON.stringify({
      hooks: { Stop: [{ matcher: 'x'.repeat(150_000), hooks: [{ type: 'command', command: 'echo ok' }] }] },
    }),
  )
  await core.createSession(socket, 'synthetic', 'owner', { resumeConversationId: conversation, bearerHash: 'owner' })
  const call = h.spawn.mock.calls[0]!
  const file = path.join(h.root, 'conversation', '.claude', 'settings.json')
  expect(fs.statSync(file).size).toBeGreaterThan(150_000)
  expect(call[1].every((arg) => arg.length < 4096)).toBe(true)
})

it('always acknowledges Bridge Stop and SubagentStop status hooks during an active stop hook', async () => {
  await core.createSession(socket, 'synthetic', 'owner', { resumeConversationId: conversation, bearerHash: 'owner' })
  const call = h.spawn.mock.calls[0]!
  for (const event of ['Stop', 'SubagentStop']) {
    const relay = launchHooks(call)[event]![0]!.hooks[0]!.args[1]!
    const url = JSON.parse(relay.match(/request\(("[^" ]+")/)![1]!)
    for (const commandRelay of [true, false]) {
      const response = await app.request(
        new Request(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${call[2].env.CLAUDE_BRIDGE_HOOK_TOKEN}`,
            ...(commandRelay ? { 'X-Bridge-Hook-Relay': 'command' } : {}),
          },
          body: JSON.stringify({ hook_event_name: event, stop_hook_active: true }),
        }),
      )
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(
        commandRelay
          ? { result: { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 } }
          : { continue: true, suppressOutput: true },
      )
    }
  }
})

it('respawns a resumed conversation with its recorded effort instead of the default (INC-2026-0099)', async () => {
  // The transcript's last assistant row ran at xhigh (chosen live via /effort);
  // the respawn used to pass the default `--effort high`.
  h.effort = { effort: 'xhigh', timestamp: '2026-11-11T10:00:00.000Z' }
  const session = await core.createSession(socket, 'synthetic', 'owner', {
    resumeConversationId: conversation,
    bearerHash: 'owner',
  })
  const args = h.spawn.mock.calls[0]![1]
  expect(args[args.indexOf('--effort') + 1]).toBe('xhigh')
  expect(session.effort).toBe('xhigh')
  for (const [exited] of h.spawn.mock.results[0]!.value.onExit.mock.calls) exited({ exitCode: 0 })
  // An explicit level from the caller (effort restart) still wins.
  await core.createSession(socket, 'synthetic', 'owner', {
    resumeConversationId: conversation,
    bearerHash: 'owner',
    effort: 'low',
  })
  const explicit = h.spawn.mock.calls[1]![1]
  expect(explicit[explicit.indexOf('--effort') + 1]).toBe('low')
})

it('keeps the default effort when the transcript names no level the CLI accepts', async () => {
  h.effort = { effort: 'ultra', timestamp: '2026-11-11T10:00:00.000Z' }
  await core.createSession(socket, 'synthetic', 'owner', { resumeConversationId: conversation, bearerHash: 'owner' })
  const args = h.spawn.mock.calls[0]![1]
  expect(args[args.indexOf('--effort') + 1]).toBe('high')
})

it('uses a durable menu choice before the next assistant row on resume (INC-2026-0099)', async () => {
  const choices = await import('./effort-selection')
  choices.rememberEffortSelection(conversation, 'max', new Date('2026-11-11T10:05:00.000Z'))
  h.effort = { effort: 'high', timestamp: '2026-11-11T10:00:00.000Z' }
  const session = await core.createSession(socket, 'synthetic', 'owner', {
    resumeConversationId: conversation,
    bearerHash: 'owner',
  })
  const args = h.spawn.mock.calls[0]![1]
  expect(args[args.indexOf('--effort') + 1]).toBe('max')
  expect(session.effort).toBe('max')
})
