import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { claudeDriver } from '../pty/claude-launch'
import { sessions } from '../pty/session-core'
import { writeSessionSettings } from '../pty/session-settings'
import { ALLOWED_HOOKS_FILE } from '../pty/user-config-snapshot'
import { getProjectSyncDir, getUserSyncDir } from '../sync/storage'
import type { PtySession } from '../types/pty'
import { hookOffer, taskOffer } from './call-offer'
import { handleLocalHookResponse } from './dispatcher'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { createHooksRoutes } from './routes'
import { forgetSessionHooks, rememberSessionHooks } from './session-end'
import type { HookMatcher, HttpHookHandler } from './types'

const id = 'open-chat'
const bearerHash = '0123456789abcdef'
const app = createHooksRoutes()
let dir: string
let own: PtySession
let plugins: string
/** The commands the client was asked to run, in order. */
let ran: string[]

const settingsFile = () => path.join(dir, '.claude', 'settings.json')
const settings = () => JSON.parse(fs.readFileSync(settingsFile(), 'utf8'))
const refresh = () => claudeDriver.userConfiguration!.refresh(own)
const offer = () => hookOffer(own, 'call', 'Bash', {}).postHooks ?? []
/** Starts the chat's CLI as a launch or a resume does; its --settings. */
function launch(token = 'token') {
  own.mcpToken = token
  return JSON.parse(writeSessionSettings(id, dir, token, own.cwd, bearerHash))
}
/** A CLI that merges --settings and the chat's settings file calls every hook of `event`. */
async function fire(event: string, flags: { hooks: Record<string, HookMatcher[]> }, file = settings()) {
  const declared = [...(flags.hooks[event] ?? []), ...(file.hooks?.[event] ?? [])].flatMap((group) => group.hooks)
  const answers = []
  for (const hook of declared as HttpHookHandler[]) {
    if (hook.type !== 'http') continue
    const answer = await app.request(new URL(hook.url).pathname, {
      method: 'POST',
      headers: { Authorization: `Bearer ${own.mcpToken}`, 'X-Bridge-Hook-Relay': 'http' },
      body: JSON.stringify({
        hook_event_name: event,
        session_id: 'n',
        tool_name: 'mcp__user-tools__Bash',
        tool_input: {},
      }),
    })
    answers.push(answer.status)
  }
  return answers
}

function publish(commands: string[]) {
  const hooks = commands.map((command) => ({ type: 'command', command }))
  const groups = { PostToolUse: [{ matcher: 'Bash', hooks }], PostToolUseFailure: [{ matcher: 'Read', hooks }] }
  fs.writeFileSync(plugins, JSON.stringify([{ id: 'mask@local', sourceRoot: '/mask', hooks: groups }]))
}
/** What "Allow hook" and its withdrawal leave of a project's hooks. */
function allow(commands: string[], event = 'PreToolUse') {
  const project = getProjectSyncDir(bearerHash, own.cwd!)
  fs.mkdirSync(project, { recursive: true })
  const hooks = { [event]: commands.map((command) => ({ matcher: 'Bash', hooks: [{ type: 'command', command }] })) }
  fs.writeFileSync(path.join(project, ALLOWED_HOOKS_FILE), JSON.stringify(commands.length ? { hooks } : {}))
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-chat-'))
  const home = path.join(dir, 'home') // the server's own: no hooks there
  fs.mkdirSync(home)
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  vi.stubEnv('BRIDGE_SYNC_BASE', path.join(dir, 'sync'))
  const user = getUserSyncDir(bearerHash)
  fs.mkdirSync(user, { recursive: true })
  plugins = path.join(user, 'plugins.json')
  ran = []
  const ws = Object.assign(new EventEmitter(), {
    readyState: 1,
    send(frame: string) {
      const message = JSON.parse(frame)
      if (message.type !== 'hook:execute') return
      ran.push(message.command)
      const result = { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 1 }
      queueMicrotask(() => handleLocalHookResponse(ws, message.requestId, result as never))
    },
  })
  own = {
    id,
    engine: 'claude',
    bearerHash,
    cwd: '/work',
    state: 'running',
    settingsDir: dir,
    ws,
    host: { hookOperations: ['post-tool'] },
    launchConfig: { bearerHash },
  } as unknown as PtySession
  sessions.set(id, own)
})
afterEach(() => {
  sessions.delete(id)
  clearSession(id)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('a chat without hooks calls Bridge for none', () => {
  const flags = launch()
  expect(settings()).not.toHaveProperty('hooks')
  const tools = Object.keys(flags.hooks).filter((event) => event === 'PreToolUse')
  expect(tools).toEqual([])
})

it('runs a hook exactly once, whether it was allowed before the launch, in the open chat or before a resume', async () => {
  allow(['known'])
  const flags = launch()
  await fire('PreToolUse', flags)
  expect(ran.splice(0)).toEqual(['known'])

  allow(['known', 'later'])
  refresh()
  await fire('PreToolUse', flags)
  expect(ran.splice(0)).toEqual(['known', 'later'])

  // The CLI starts again in the same folder, with a credential of its own.
  const resumed = launch('token-of-the-resumed-cli')
  await fire('PreToolUse', resumed)
  expect(ran.splice(0)).toEqual(['known', 'later'])
})

it('a withdrawn hook stops at the next call, before the CLI has read its settings again', async () => {
  allow(['check', 'stays'])
  const flags = launch()
  const stale = settings()
  allow(['stays'])
  refresh()
  expect(await fire('PreToolUse', flags, stale)).toEqual([200, 200])
  expect(ran.splice(0)).toEqual(['stays'])
  expect(settings().hooks.PreToolUse).toHaveLength(1)

  allow([])
  refresh()
  expect(settings()).not.toHaveProperty('hooks')
  expect(settings().permissions.deny).toEqual(expect.any(Array))
  allow(['check'])
  refresh()
  await fire('PreToolUse', flags)
  expect(ran).toEqual(['check'])
})

it('keeps the hooks of a chat that came back to Claude while its first CLI was still ending', async () => {
  allow(['check'])
  launch()
  const leaving = { ...own }
  rememberSessionHooks(leaving)
  const flags = launch('token-of-the-second-cli')
  forgetSessionHooks(leaving)
  expect(await fire('PreToolUse', flags)).toEqual([200])
  expect(ran).toEqual(['check'])
})

it('names no session and no credential in the file, which another process of the chat may read', () => {
  allow(['check'])
  launch()
  const first = JSON.stringify(settings().hooks)
  expect(first).toContain('/api/hooks/current/PreToolUse/')
  expect(first).not.toContain(id)
  expect(first).not.toContain('Bearer token')
  writeSessionSettings('another-session', dir, 'other', own.cwd, bearerHash)
  expect(JSON.stringify(settings().hooks)).toBe(first)
  clearSession('another-session')
})

it('replaces the file whole, and leaves alone what a link in its place points to', () => {
  const foreign = path.join(dir, 'foreign.json')
  fs.writeFileSync(foreign, '{"theirs":true}')
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
  try {
    fs.symlinkSync(foreign, settingsFile())
  } catch {
    fs.copyFileSync(foreign, settingsFile()) // Windows without the right to make links
  }
  allow(['check'])
  launch()
  expect(fs.readFileSync(foreign, 'utf8')).toBe('{"theirs":true}')
  expect(settings()).not.toHaveProperty('theirs')
  expect(fs.readdirSync(path.dirname(settingsFile())).filter((name) => name.endsWith('.tmp'))).toEqual([])
  const written = fs.statSync(settingsFile()).mtimeMs
  refresh()
  expect(fs.statSync(settingsFile()).mtimeMs).toBe(written) // nothing changed: the CLI has nothing to read
})

it('hands the client the post hooks of the open chat in the order they are declared', () => {
  launch()
  expect(offer()).toEqual([])
  publish(['original'])
  refresh()
  const original = offer()[0]!.hookId
  expect(offer()).toMatchObject([
    {
      command: 'original',
      pluginId: 'mask@local',
      required: true,
      codexToolHook: { source: 'plugin', matcher: 'Bash' },
    },
  ])
  expect(taskOffer(own, { taskId: 'task', toolName: 'Read', input: {} }).postHooks).toMatchObject([
    { command: 'original', event: 'PostToolUseFailure' },
  ])
  const hooks = { PostToolUse: [{ hooks: [{ type: 'command' as const, command: 'other' }] }] }
  const other = registerSessionHooks(id, hooks, { kind: 'plugin', pluginId: 'other', manifestPath: '/other' })
  const [codex] = other.values()
  codex!.codexToolHook = true

  publish(['first', 'original', 'first'])
  refresh()
  expect(offer().map((hook) => hook.command)).toEqual(['first', 'original', 'first'])
  expect(new Set(offer().map((hook) => hook.hookId)).size).toBe(3)
  expect(offer()[1]!.hookId).toBe(original)
  publish([])
  refresh()
  expect(offer()).toEqual([])
  expect(listSession(id)).toContain(codex)
})

it('takes the hooks of the project instead of the account, and none once hooks are turned off', () => {
  publish(['user-only'])
  const project = getProjectSyncDir(bearerHash, own.cwd!)
  fs.mkdirSync(project, { recursive: true })
  const account = plugins
  plugins = path.join(project, 'plugins.json')
  publish(['project'])
  launch()
  expect(offer().map((hook) => hook.command)).toEqual(['project'])
  fs.writeFileSync(path.join(path.dirname(account), 'settings.json'), '{"disableAllHooks":true}')
  refresh()
  expect(offer()).toEqual([])
  expect(settings()).not.toHaveProperty('hooks')
})
