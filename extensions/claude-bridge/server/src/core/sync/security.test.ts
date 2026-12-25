import 'reflect-metadata'
import fs from 'fs'
import path from 'path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

const syncBase = await vi.hoisted(async () => {
  // An absolute path on every platform: on Windows '/tmp/…' has no drive, so
  // the readers' resolved paths never matched the fixture's file paths.
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const value = join(tmpdir(), `bridge-sync-security-${process.pid}-${Date.now()}`)
  process.env.BRIDGE_SYNC_BASE = value
  return value
})

vi.mock('../auth/tokens', () => ({
  resolveToken: vi.fn(async (token: string) =>
    token === 'owner-secret' ? { tokenId: 'owner-id', userName: 'owner' } : null,
  ),
}))

import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { createSyncRoutes } from './routes'
import { getUserSyncDir } from './storage'
import { getProjectSyncDir, prepareSyncStorage, publishedFileRoot } from './storage'

afterAll(() => fs.rmSync(syncBase, { recursive: true, force: true }))
afterEach(() => vi.restoreAllMocks())
// The publication tests below create and recover real directory trees (up to
// 100 neighbours, renames, links): the whole file takes 0.6 s on Linux CI but
// 1-3 s per test on Windows, and over 5 s inside a full parallel run there.
// The bound covers that file-system work, not a retry.
const FILE_TREE_MS = 30_000

describe('sync route isolation', () => {
  it.each(['user', 'project'])('addressed %s resolution never enumerates, including absent roots', (kind) => {
    const hash = tokenHash('constant-cost-' + kind)
    const target = kind === 'user' ? getUserSyncDir(hash) : getProjectSyncDir(hash, '/target')
    const parent = path.dirname(target)
    fs.mkdirSync(parent, { recursive: true })
    const entries = vi.spyOn(fs, 'readdirSync')
    for (const count of [0, 10, 100]) {
      for (let i = 0; i < count; i++)
        fs.mkdirSync(path.join(parent, i.toString(16).padStart(16, '0')), { recursive: true })
      for (const state of ['absent', 'published', 'backup']) {
        fs.rmSync(target, { recursive: true, force: true })
        if (state !== 'absent') fs.mkdirSync(target + (state === 'backup' ? '.previous' : ''), { recursive: true })
        entries.mockClear()
        expect(kind === 'user' ? getUserSyncDir(hash) : getProjectSyncDir(hash, '/target')).toBe(target)
        expect(publishedFileRoot(hash, path.join(target, 'CLAUDE.md'))).toBe(target)
        expect(entries).not.toHaveBeenCalled()
      }
    }
  })
  it.each(['user', 'project'])(
    'recovers only the addressed %s legacy backup before the first partial POST',
    async (kind) => {
      const hash = tokenHash('owner-secret')
      const projectPath = '/legacy-first-post'
      const destination = kind === 'user' ? getUserSyncDir(hash) : getProjectSyncDir(hash, projectPath)
      // Existing user fixtures may have published a root: this fixture models
      // an interrupted publication whose only committed tree is the backup.
      fs.rmSync(destination, { recursive: true, force: true })
      const backup = destination + '.candidate-first-post.previous'
      fs.mkdirSync(path.join(backup, 'skills', 'retained'), { recursive: true })
      fs.writeFileSync(path.join(backup, 'skills', 'retained', 'SKILL.md'), 'retained skill')
      prepareSyncStorage(syncBase)
      const response = await createSyncRoutes().request(`/api/sync/${hash}/${kind}`, {
        method: 'POST',
        headers: { Authorization: 'Bearer owner-secret', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(kind === 'project' ? { projectPath } : {}), rules: { 'new.md': 'new rule' } }),
      })
      expect(response.status).toBe(200)
      expect(fs.readFileSync(path.join(destination, 'skills', 'retained', 'SKILL.md'), 'utf8')).toBe('retained skill')
      expect(fs.existsSync(backup)).toBe(false)
    },
  )
  it.each(['user', 'project'])(
    'file reads recover only the addressed %s root',
    async (kind) => {
      const hash = tokenHash('owner-secret')
      const target = kind === 'user' ? getUserSyncDir(hash) : getProjectSyncDir(hash, '/isolated-target')
      fs.mkdirSync(target, { recursive: true })
      fs.writeFileSync(path.join(target, 'CLAUDE.md'), 'target')
      const broken = getProjectSyncDir(hash, '/broken-neighbour-' + kind)
      for (const suffix of ['one', 'two']) {
        fs.mkdirSync(`${broken}.candidate-${suffix}.previous`, { recursive: true })
        fs.writeFileSync(path.join(`${broken}.candidate-${suffix}.previous`, 'CLAUDE.md'), suffix)
      }
      const entries = vi.spyOn(fs, 'readdirSync')
      const app = createSyncRoutes()
      for (const count of [0, 10, 100]) {
        for (let i = 0; i < count; i++)
          fs.mkdirSync(getProjectSyncDir(hash, `/neighbour-${kind}-${i}`), { recursive: true })
        entries.mockClear()
        const response = await app.request(
          `/api/sync/${hash}/file?path=${encodeURIComponent(path.join(target, 'CLAUDE.md'))}`,
          {
            headers: { Authorization: 'Bearer owner-secret' },
          },
        )
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ content: 'target' })
        expect(entries).not.toHaveBeenCalled()
        for (const suffix of ['one', 'two'])
          expect(fs.readFileSync(path.join(`${broken}.candidate-${suffix}.previous`, 'CLAUDE.md'), 'utf8')).toBe(suffix)
      }
      const inventory = await app.request(`/api/sync/${hash}/status`, {
        headers: { Authorization: 'Bearer owner-secret' },
      })
      expect(inventory.status).toBe(200)
      expect(fs.readFileSync(path.join(target, 'CLAUDE.md'), 'utf8')).toBe('target')
    },
    FILE_TREE_MS,
  )

  it.each(['project', 'owner'])(
    'rejects a linked %s directory at every publication reader',
    async (kind) => {
      const hash = tokenHash('owner-secret')
      const root = getProjectSyncDir(hash, '/linked-' + kind)
      const outside = path.join(syncBase, 'outside-' + kind)
      fs.mkdirSync(outside, { recursive: true })
      fs.writeFileSync(path.join(outside, 'CLAUDE.md'), 'outside-secret')
      const link = kind === 'project' ? root : path.dirname(root)
      // The owner case uses a distinct owner so other fixtures remain intact.
      const ownHash = kind === 'owner' ? tokenHash('different-secret') : hash
      const actualLink = kind === 'owner' ? path.join(syncBase, 'projects', ownHash) : link
      fs.mkdirSync(path.dirname(actualLink), { recursive: true })
      fs.symlinkSync(outside, actualLink, 'junction')
      try {
        const { publishedProjects, publishedFileRoot } = await import('./storage')
        if (kind === 'owner') {
          expect(() => publishedProjects(ownHash)).toThrow()
          expect(() => publishedFileRoot(ownHash, path.join(actualLink, '1234567890abcdef', 'CLAUDE.md'))).toThrow()
        } else {
          expect(publishedProjects(hash).some((project) => project.directory === root)).toBe(false)
          expect(() => publishedFileRoot(hash, path.join(root, 'CLAUDE.md'))).toThrow()
        }
        expect(fs.readFileSync(path.join(outside, 'CLAUDE.md'), 'utf8')).toBe('outside-secret')
      } finally {
        fs.unlinkSync(actualLink)
      }
    },
    FILE_TREE_MS,
  )
  it.each(['published', 'stable-backup', 'legacy-backup'])(
    'all readers expose only the published snapshot (%s)',
    async (state) => {
      const hash = tokenHash('owner-secret')
      const projectPath = `/project/${state}`
      const destination = getProjectSyncDir(hash, projectPath)
      const backup = state === 'legacy-backup' ? `${destination}.candidate-old.previous` : `${destination}.previous`
      const visible = state === 'published' ? destination : backup
      fs.mkdirSync(visible, { recursive: true })
      fs.writeFileSync(path.join(visible, '_projectPath.txt'), projectPath)
      fs.writeFileSync(path.join(visible, 'CLAUDE.md'), 'published')
      const candidate = `${destination}.candidate-in-progress`
      fs.mkdirSync(candidate, { recursive: true })
      fs.writeFileSync(path.join(candidate, '_projectPath.txt'), projectPath)
      fs.writeFileSync(path.join(candidate, 'CLAUDE.md'), 'unpublished')
      const app = createSyncRoutes()
      const headers = { Authorization: 'Bearer owner-secret' }
      for (const route of ['status', 'tree']) {
        const response = await app.request(`/api/sync/${hash}/${route}`, { headers })
        expect(response.status).toBe(200)
        const body = (await response.json()) as { projects: Array<{ projectPath: string; path?: string }> }
        expect(body.projects.filter((project) => project.projectPath === projectPath)).toHaveLength(1)
        expect(JSON.stringify(body)).not.toContain('.candidate-')
        expect(JSON.stringify(body)).not.toContain('.previous')
      }
      for (const hidden of [candidate, backup]) {
        const response = await app.request(
          `/api/sync/${hash}/file?path=${encodeURIComponent(path.join(hidden, 'CLAUDE.md'))}`,
          { headers },
        )
        expect(response.status).toBe(403)
      }
      const response = await app.request(
        `/api/sync/${hash}/file?path=${encodeURIComponent(path.join(destination, 'CLAUDE.md'))}`,
        { headers },
      )
      expect(await response.json()).toMatchObject({ content: 'published' })
    },
    FILE_TREE_MS,
  )

  it('rejects decoded path traversal before resolving a filesystem path', async () => {
    expect(() => getUserSyncDir('../../tmp')).toThrow('Invalid tokenId')
    const app = createSyncRoutes()
    const response = await app.request('/api/sync/..%2F..%2Ftmp/status', {
      headers: { Authorization: 'Bearer owner-secret' },
    })
    expect(response.status).toBe(400)
  })

  it('requires a valid bearer that owns the hash in the URL', async () => {
    const app = createSyncRoutes()
    const hash = tokenHash('owner-secret')
    const unauthenticated = await app.request(`/api/sync/${hash}/status`)
    expect(unauthenticated.status).toBe(401)

    const wrongOwner = await app.request(`/api/sync/${hash}/status`, {
      headers: { Authorization: 'Bearer someone-else' },
    })
    expect(wrongOwner.status).toBe(401)

    const otherHash = tokenHash('different-secret')
    const mismatched = await app.request(`/api/sync/${otherHash}/status`, {
      headers: { Authorization: 'Bearer owner-secret' },
    })
    expect(mismatched.status).toBe(403)
  })

  it('rejects an oversized upload before parsing its JSON', async () => {
    const app = createSyncRoutes()
    const hash = tokenHash('owner-secret')
    const response = await app.request(`/api/sync/${hash}/user`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner-secret',
        'Content-Type': 'application/json',
        'Content-Length': String(11 * 1024 * 1024),
      },
      body: '{}',
    })
    expect(response.status).toBe(413)
  })
})
