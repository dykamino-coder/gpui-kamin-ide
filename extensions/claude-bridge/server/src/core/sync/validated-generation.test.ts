import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { refreshMissedPlugins } from './refresh-configurations'
import type { EngineDriver, EngineLaunch } from '../pty/engine-driver'
import type { PtySession } from '../types/pty'
import { launchWithPlugins, pluginReloadPending } from '../pty/session-plugin-change'
import { withSyncSnapshotLock } from './lock'
import { createSyncRoutes } from './routes'
import { mergeClaudeClientHooks } from '../hooks/source-merger'
import { userConfigSnapshot } from '../pty/user-config-snapshot'

const state = vi.hoisted(() => ({
  sessions: [] as unknown[],
  activate: vi.fn(),
  prepare: vi.fn(),
  send: vi.fn(),
  queue: vi.fn(),
}))
vi.mock('../pty/engine-drivers', () => {
  const driver = {
    id: 'antigravity',
    userConfiguration: {
      prepare: state.prepare,
      applyAtIdle: true,
      reloadSkillsCommand: '/skills reload',
    },
  }
  return { engineDriver: () => driver }
})
vi.mock('../pty/session-core', () => ({ getAllSessions: () => state.sessions }))
vi.mock('../pty/session-input-coordinator', () => ({ requestMaintenanceSubmission: state.queue }))
vi.mock('../pty/session-io', () => ({ sendToClient: state.send }))
vi.mock('../auth/tokens', () => ({ resolveToken: async () => ({ tokenId: 'test' }) }))
vi.mock('../logging', () => ({ warnLog: vi.fn(), debugLog: vi.fn() }))

let root: string
const token = tokenHash('test')
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-validated-'))
  vi.stubEnv('BRIDGE_SYNC_BASE', root)
  state.sessions = [{ engine: 'antigravity', state: 'running', bearerHash: token, cwd: '/workspace', ws: {} }]
  state.prepare.mockReturnValue({ activate: state.activate })
})
afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

async function sync(value: string, extra: Record<string, unknown> = {}) {
  const response = await createSyncRoutes().request('/api/sync/' + token + '/project', {
    method: 'POST',
    headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectPath: '/workspace', skills: { 'demo/SKILL.md': value }, ...extra }),
  })
  expect(response.status).toBe(200)
}

it('prepares one generation for a live chat', async () => {
  await sync('one')
  expect(state.prepare).toHaveBeenCalledTimes(1)
  expect(state.activate).toHaveBeenCalledTimes(1)
  expect(state.queue).toHaveBeenCalledTimes(1)
})

it('publishes only after a session has copied the snapshot it starts with', async () => {
  let copied!: () => void
  const copying = withSyncSnapshotLock(token, () => new Promise<void>((done) => (copied = done)))
  const publication = sync('one')
  const first = await Promise.race([
    publication.then(() => 'published'),
    new Promise((r) => setTimeout(r, 50, 'waits')),
  ])
  expect(first).toBe('waits')
  copied()
  await Promise.all([copying, publication])
  expect(state.prepare).toHaveBeenCalledTimes(1)
})

it('does not activate or submit an invalid live generation', async () => {
  state.prepare.mockImplementation(() => {
    throw new Error('failed generation')
  })
  await sync('two')
  expect(state.queue).not.toHaveBeenCalled()
  expect(state.activate).not.toHaveBeenCalled()
  expect(state.send).toHaveBeenCalledWith({}, expect.objectContaining({ type: 'session:error' }))
})

it('adds the allowed hooks of a project until they are withdrawn', async () => {
  const hooks = (command: string) => JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })
  const commands = () =>
    mergeClaudeClientHooks('/workspace', userConfigSnapshot(token, '/workspace').settings).hooks.Stop?.flatMap(
      (group) => group.hooks.map((hook) => 'command' in hook && hook.command),
    )
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  await sync('one', { settings: '{}', allowedHooks: hooks('mine') })
  expect(commands()).toEqual(['mine'])
  await sync('two', { settings: '{}' })
  expect(commands()).toBeUndefined()
})

it('catches up only the process that missed publication while starting', async () => {
  const chat = { ...(state.sessions[0] as PtySession), id: 'starting' } as PtySession
  const launch = { sessionId: chat.id, config: { bearerHash: token, cwd: chat.cwd } } as EngineLaunch
  const driver = {
    userConfiguration: { applyAtIdle: true },
    async launch(request: EngineLaunch) {
      request.pluginsLinked!('initial')
      await sync('one', { plugins: { demo: { name: 'demo', id: 'demo', sourceRoot: '/local' } } })
      expect(state.queue).toHaveBeenCalledTimes(1)
      state.sessions.push(chat)
      return chat
    },
  } as EngineDriver
  await launchWithPlugins(driver, launch).then(refreshMissedPlugins)
  expect(state.queue).toHaveBeenCalledTimes(2)
  expect(pluginReloadPending(chat)).toBe(true)
  state.queue.mock.calls[1]![7]()
  expect(pluginReloadPending(chat)).toBe(false)
})
