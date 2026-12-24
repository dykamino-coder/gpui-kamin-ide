import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { writeSessionSettings } from '../pty/session-settings'
import { claudeDriver } from '../pty/claude-launch'
import { getProjectSyncDir, getUserSyncDir } from '../sync/storage'
import type { PtySession } from '../types/pty'
import { hookOffer, taskOffer } from './call-offer'
import { ranOnClient } from './client-post-hooks'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { mergeAllHooks } from './source-merger'
import type { HookInputPayload } from './types'

const id = 'live-approval'
const bearerHash = '0123456789abcdef'
let dir: string
let own: PtySession
let plugins: string
const refresh = () => claudeDriver.userConfiguration!.refresh(own)
const offer = () => hookOffer(own, 'call', 'Bash', {}).postHooks ?? []
function publish(commands: string[]) {
  const hooks = commands.map((command) => ({ type: 'command', command }))
  fs.writeFileSync(
    plugins,
    JSON.stringify([
      {
        id: 'mask@local',
        sourceRoot: '/mask',
        hooks: {
          PostToolUse: [{ matcher: 'Bash', hooks }],
          PostToolUseFailure: [{ matcher: 'Read', hooks }],
          PreToolUse: [{ matcher: 'Bash', hooks }],
        },
      },
    ]),
  )
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-approval-'))
  vi.spyOn(os, 'homedir').mockReturnValue(dir)
  vi.stubEnv('BRIDGE_SYNC_BASE', path.join(dir, 'sync'))
  const user = getUserSyncDir(bearerHash)
  fs.mkdirSync(user, { recursive: true })
  plugins = path.join(user, 'plugins.json')
  own = {
    id,
    engine: 'claude',
    bearerHash,
    cwd: '/work',
    state: 'running',
    settingsDir: dir,
    host: { hookOperations: ['post-tool'] },
    launchConfig: { bearerHash },
  } as unknown as PtySession
})
afterEach(() => {
  clearSession(id)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('applies reviewed post hooks on the next Bridge call and background task without restarting Claude', () => {
  expect(offer()).toEqual([])
  publish(['mask'])
  refresh()
  const first = offer()
  expect(first).toMatchObject([
    { command: 'mask', pluginId: 'mask@local', required: true, codexToolHook: { source: 'plugin', matcher: 'Bash' } },
  ])
  expect(taskOffer(own, { taskId: 'task', toolName: 'Read', input: {} }).postHooks).toMatchObject([
    { command: 'mask', event: 'PostToolUseFailure' },
  ])
  refresh()
  expect(offer()).toEqual(first)
  expect(listSession(id).some((hook) => hook.event === 'PreToolUse')).toBe(false)
  publish([])
  refresh()
  expect(offer()).toEqual([])
  expect(listSession(id)).toHaveLength(0)
})

it('preserves native relay ids, suppresses revoked commands and leaves other engines alone', () => {
  publish(['original'])
  const merged = mergeAllHooks(undefined, [], plugins)
  registerSessionHooks(id, merged.hooks, (group) => merged.sourceByMatcher.get(group)!)
  const original = offer()[0]!.hookId
  const other = registerSessionHooks(
    id,
    { PostToolUse: [{ hooks: [{ type: 'command', command: 'other' }] }] },
    { kind: 'plugin', pluginId: 'other', manifestPath: '/other' },
  )
    .values()
    .next().value!
  other.codexToolHook = true
  refresh()
  expect(offer().map((hook) => hook.hookId)).toEqual([original])
  publish(['first', 'original', 'first'])
  refresh()
  expect(offer().map((hook) => hook.command)).toEqual(['first', 'original', 'first'])
  expect(offer()[1]!.hookId).toBe(original)
  publish(['replacement'])
  refresh()
  expect(offer().map((hook) => hook.command)).toEqual(['replacement'])
  expect(
    ranOnClient(id, original, {
      session_id: id,
      hook_event_name: 'PostToolUse',
      tool_name: 'mcp__user-tools__Bash',
    } satisfies HookInputPayload)?.exitCode,
  ).toBe(0)
  publish(['original'])
  refresh()
  expect(offer().map((hook) => hook.hookId)).toEqual([original])
  expect(listSession(id)).toContain(other)
})

it('respects disabled hooks, the authenticated profile and client capabilities', () => {
  publish(['mask'])
  const settings = path.join(path.dirname(plugins), 'settings.json')
  fs.writeFileSync(settings, '{"disableAllHooks":true}')
  refresh()
  expect(offer()).toEqual([])
  fs.unlinkSync(settings)
  own.bearerHash = '0011223344556677'
  refresh()
  expect(offer()).toEqual([])
  own.bearerHash = bearerHash
  own.host!.hookOperations = []
  refresh()
  expect(listSession(id)).toHaveLength(0)
})

it('uses the same project overrides at launch and refresh, including an empty project list', () => {
  publish(['user-only'])
  const project = getProjectSyncDir(bearerHash, own.cwd!)
  fs.mkdirSync(project, { recursive: true })
  plugins = path.join(project, 'plugins.json')
  publish(['project'])
  writeSessionSettings(id, dir, 'fixture', own.cwd, bearerHash)
  expect(offer().map((hook) => hook.command)).toEqual(['project'])
  const initial = offer()[0]!.hookId
  refresh()
  expect(offer().map((hook) => hook.hookId)).toEqual([initial])
  fs.writeFileSync(plugins, '[]')
  refresh()
  expect(offer()).toEqual([])
})
