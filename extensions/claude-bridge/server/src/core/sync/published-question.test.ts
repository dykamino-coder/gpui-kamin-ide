import 'reflect-metadata'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const tmp = (process.env.TMPDIR || process.env.TEMP || '/tmp').replace(/[\\/]$/, '')
  process.env.BRIDGE_SYNC_BASE = `${tmp}/bridge-sync-question-${process.pid}-${Date.now()}`
})
vi.mock('../auth/tokens', () => ({
  resolveToken: vi.fn(async (token: string) =>
    token === 'owner-secret' ? { tokenId: 'owner-id', userName: 'owner' } : null,
  ),
}))
vi.mock('../pty/session-core', () => ({ getAllSessions: () => [] }))
vi.mock('./refresh-configurations', () => ({ refreshUserConfigurations: vi.fn() }))

import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { refreshUserConfigurations } from './refresh-configurations'
import { createSyncRoutes } from './routes'
import { userConfigSnapshot } from '../pty/user-config-snapshot'
import { getProjectSyncDir, getUserSyncDir } from './storage'

const hash = tokenHash('owner-secret')
const app = createSyncRoutes()
const post = async (route: string, body: string) => {
  const response = await app.request(`/api/sync/${hash}/${route}`, {
    method: 'POST',
    headers: { Authorization: 'Bearer owner-secret', 'Content-Type': 'application/json' },
    body,
  })
  return { status: response.status, data: await response.json() }
}
const ask = (text: string, projectPath?: string) =>
  post('published', JSON.stringify({ digest: crypto.createHash('sha256').update(text).digest('hex'), projectPath }))
// Not what JSON.stringify would write: the digest is of the text as it was sent.
const text = '{ "skills": { "demo/SKILL.md": "# demo" }, "agents": {}, "commands": {} }'

afterEach(() => {
  fs.rmSync(process.env.BRIDGE_SYNC_BASE!, { recursive: true, force: true })
  vi.mocked(refreshUserConfigurations).mockClear()
})

it('answers yes only for what is published now, and applies it as an upload would', async () => {
  expect(await ask(text)).toEqual({ status: 200, data: { ok: false } })
  expect(fs.existsSync(getUserSyncDir(hash))).toBe(false)
  expect(refreshUserConfigurations).not.toHaveBeenCalled()

  await post('user', text)
  expect(await ask(text)).toEqual({ status: 200, data: { ok: true } })
  const [uploaded, repeated] = vi.mocked(refreshUserConfigurations).mock.calls
  expect(uploaded![2]).toMatchObject({ changed: true, count: 1 })
  expect(repeated![2]).toEqual({ ...uploaded![2], changed: false })

  await post('user', text.replace('# demo', '# other'))
  expect((await ask(text)).data).toEqual({ ok: false })
})

it('asks for the content again when the published files are not the ones it wrote', async () => {
  await post('user', text)
  const file = path.join(getUserSyncDir(hash), 'skills/demo/SKILL.md')
  fs.writeFileSync(file, '# edited on the server')
  expect((await ask(text)).data).toEqual({ ok: false })
  fs.rmSync(getUserSyncDir(hash), { recursive: true })
  expect((await ask(text)).data).toEqual({ ok: false })
})

it('keeps each project apart from the others and from the user', async () => {
  const project = JSON.stringify({ projectPath: '/a', skills: {}, agents: {}, commands: {} })
  await post('project', project)
  expect((await ask(project, '/a')).data).toEqual({ ok: true })
  expect((await ask(project, '/b')).data).toEqual({ ok: false })
  expect((await ask(project)).data).toEqual({ ok: false })
  expect((await post('published', '{}')).status).toBe(400)
  expect((await post('published', '{"digest":"x","projectPath":7}')).status).toBe(400)
})

it('gives a project the plugins of the user, until it sends its own', async () => {
  const plugin = (id: string) => ({
    id,
    name: id.split('@')[0],
    marketplace: 'm',
    sourceRoot: '/p',
    manifest: {},
    skills: {},
  })
  const project = (more: object) =>
    post('project', JSON.stringify({ projectPath: '/a', skills: {}, agents: {}, commands: {}, ...more }))
  const ids = () => {
    const { plugins, pluginRoot } = userConfigSnapshot(hash, '/a')
    const index = JSON.parse(fs.readFileSync(plugins, 'utf8')) as { id: string; dirName: string }[]
    expect(index.every(({ dirName }) => fs.existsSync(path.join(pluginRoot, dirName)))).toBe(true)
    return index.map(({ id }) => id)
  }
  await post('user', JSON.stringify({ skills: {}, agents: {}, commands: {}, plugins: { 'a@m': plugin('a@m') } }))
  await project({ plugins: { 'b@m': plugin('b@m') } })
  expect(ids()).toEqual(['b@m'])
  await project({ userPlugins: true })
  expect(ids()).toEqual(['a@m'])
  expect(fs.existsSync(path.join(getProjectSyncDir(hash, '/a'), 'plugins'))).toBe(false)
  await project({ plugins: {} })
  expect(ids()).toEqual([])
})
