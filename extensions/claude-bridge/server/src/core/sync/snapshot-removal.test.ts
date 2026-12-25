// The client turned its home-folder synchronisation off: the server removes
// every copy of the token's uploads (none can come back through startup
// recovery), and a session launched afterwards keeps no synced instructions.
import 'reflect-metadata'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, expect, it, vi } from 'vitest'

const syncBase = await vi.hoisted(async () => {
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const value = join(tmpdir(), `bridge-sync-removal-${process.pid}-${Date.now()}`)
  process.env.BRIDGE_SYNC_BASE = value
  return value
})

vi.mock('../auth/tokens', () => ({
  resolveToken: vi.fn(async (token: string) =>
    ['owner-secret', 'other-secret'].includes(token) ? { tokenId: token, userName: token } : null,
  ),
}))

import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { createSyncApi } from './snapshot-removal'
import { getProjectSyncDir, getUserSyncDir, prepareSyncStorage, syncTurnedOff } from './storage'
import { linkSessionPlugins } from '../pty/session-plugin-generation'
import { applySyncData } from '../pty/session-settings'

afterAll(() => fs.rmSync(syncBase, { recursive: true, force: true }))

const owner = tokenHash('owner-secret')
const other = tokenHash('other-secret')

/** A published snapshot as an upload leaves it on disk. */
function publish(hash: string, project: string | undefined, files: Record<string, string>) {
  const root = project ? getProjectSyncDir(hash, project) : getUserSyncDir(hash)
  fs.rmSync(root, { recursive: true, force: true })
  fs.mkdirSync(root, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), content)
  }
}

const remove = (hash: string, token?: string) =>
  createSyncApi().request(`/api/sync/${hash}`, {
    method: 'DELETE',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })

it('removes the user snapshot, its recovery siblings and every project snapshot of the token only', async () => {
  prepareSyncStorage(syncBase)
  const project = path.join(os.tmpdir(), 'removal-project')
  publish(owner, undefined, { 'agents/a.md': 'agent', 'CLAUDE.md': 'mine' })
  publish(owner, project, { 'CLAUDE.md': 'p' })
  publish(other, undefined, { 'agents/b.md': 'agent' })
  const users = path.dirname(getUserSyncDir(owner))
  for (const sibling of ['.previous', '.candidate-x', '.candidate-y.previous'])
    fs.mkdirSync(path.join(users, owner + sibling, 'agents'), { recursive: true })

  expect((await remove(owner)).status).toBe(401)
  expect((await remove(owner, 'other-secret')).status).toBe(403)
  const response = await remove(owner, 'owner-secret')
  expect(response.status).toBe(200)
  // Opening the API already folds .previous backups into the live snapshot.
  expect(await response.json()).toEqual({ ok: true, removed: 3 })
  // The missing snapshots are the owner's choice, not a lost upload; only theirs.
  expect(syncTurnedOff(owner)).toBe(true)
  expect(syncTurnedOff(other)).toBe(false)

  expect(fs.readdirSync(users).filter((name) => name.startsWith(owner))).toEqual([])
  expect(fs.existsSync(path.join(syncBase, 'projects', owner))).toBe(false)
  expect(fs.readFileSync(path.join(getUserSyncDir(other), 'agents', 'b.md'), 'utf8')).toBe('agent')
  // A restart finds nothing to recover.
  prepareSyncStorage(syncBase)
  expect(fs.readdirSync(users).filter((name) => name.startsWith(owner))).toEqual([])
  expect((await (await remove(owner, 'owner-secret')).json()).removed).toBe(0)
})

it('a session launched after the removal drops the synced user and project instruction blocks', async () => {
  const project = path.join(os.tmpdir(), 'removal-session-project')
  publish(owner, undefined, { 'CLAUDE.md': 'user rules', 'agents/helper.md': 'agent', 'plugins/demo/a.md': 'plugin' })
  publish(owner, project, { 'CLAUDE.md': 'project rules' })
  const settingsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'removal-session-'))
  fs.writeFileSync(path.join(settingsDir, 'CLAUDE.md'), '# Bridge\n\nown text\n')
  applySyncData(settingsDir, owner, project)
  await linkSessionPlugins(settingsDir, owner, project)
  const applied = fs.readFileSync(path.join(settingsDir, 'CLAUDE.md'), 'utf8')
  expect(applied).toContain('# User Instructions (synced)\n\nuser rules')
  expect(applied).toContain('# Project Instructions (synced)\n\nproject rules')
  const copies = ['.claude/agents/helper.md', '.bridge-plugins/demo/a.md'].map((file) => path.join(settingsDir, file))
  for (const copy of copies) expect(fs.existsSync(copy)).toBe(true)

  expect((await remove(owner, 'owner-secret')).status).toBe(200)
  applySyncData(settingsDir, owner, project)
  await linkSessionPlugins(settingsDir, owner, project)
  expect(fs.readFileSync(path.join(settingsDir, 'CLAUDE.md'), 'utf8')).toBe('# Bridge\n\nown text\n')
  for (const copy of copies) expect(fs.existsSync(copy)).toBe(false)
  fs.rmSync(settingsDir, { recursive: true, force: true })
})

it('a snapshot without CLAUDE.md (the category was not sent) removes the earlier synced block', () => {
  publish(owner, undefined, { 'CLAUDE.md': 'old rules' })
  const settingsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'removal-category-'))
  applySyncData(settingsDir, owner, undefined)
  expect(fs.readFileSync(path.join(settingsDir, 'CLAUDE.md'), 'utf8')).toContain('old rules')
  publish(owner, undefined, { 'agents/a.md': 'agent' })
  applySyncData(settingsDir, owner, undefined)
  expect(fs.readFileSync(path.join(settingsDir, 'CLAUDE.md'), 'utf8')).not.toContain('old rules')
  fs.rmSync(settingsDir, { recursive: true, force: true })
})
