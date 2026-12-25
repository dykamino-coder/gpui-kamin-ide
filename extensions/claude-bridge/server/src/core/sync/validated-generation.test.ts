import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { withSyncSnapshotLock } from './lock'
import { createSyncRoutes } from './routes'
import { mergeClaudeClientHooks } from '../hooks/source-merger'
import { userConfigSnapshot } from '../pty/user-config-snapshot'

const state = vi.hoisted(() => ({
  sessions: [] as unknown[],
  enabled: false,
  validate: vi.fn(),
  activate: vi.fn(),
  prepare: vi.fn(),
  send: vi.fn(),
  queue: vi.fn(),
}))
vi.mock('../pty/engine-drivers', () => {
  const driver = {
    id: 'antigravity',
    userConfiguration: {
      validate: state.validate,
      prepare: state.prepare,
      applyAtIdle: true,
      reloadSkillsCommand: '/skills reload',
    },
  }
  return { engineDrivers: () => [driver], engineDriver: () => driver }
})
vi.mock('../engine/engine-enablement', () => ({ engineEnabled: () => state.enabled }))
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
  state.enabled = false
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

it('prepares one validated live generation when there is no independent publication verdict', async () => {
  await sync('one')
  expect(state.validate).not.toHaveBeenCalled()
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

it('rechecks a rejection before activation and keeps the last intact generation', async () => {
  state.enabled = true
  state.validate.mockImplementation(() => {
    throw new Error('invalid publication')
  })
  await sync('three')
  expect(state.validate).toHaveBeenCalledTimes(2)
  expect(state.prepare).not.toHaveBeenCalled()
  expect(state.queue).not.toHaveBeenCalled()
  expect(state.activate).not.toHaveBeenCalled()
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
