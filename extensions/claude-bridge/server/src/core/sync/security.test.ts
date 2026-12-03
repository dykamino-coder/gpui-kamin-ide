import 'reflect-metadata'
import fs from 'fs'
import path from 'path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const syncBase = vi.hoisted(() => {
  const value = `${(process.env.TMPDIR || '/tmp').replace(/\/$/, '')}/bridge-sync-security-${process.pid}-${Date.now()}`
  process.env.BRIDGE_SYNC_BASE = value
  return value
})

vi.mock('../auth/tokens', () => ({
  resolveToken: vi.fn(async (token: string) =>
    token === 'owner-secret' ? { tokenId: 'owner-id', userName: 'owner' } : null,
  ),
}))

import { createSyncRoutes, getUserSyncDir, tokenHash } from './routes'
import { getProjectSyncDir } from './storage'

afterAll(() => fs.rmSync(syncBase, { recursive: true, force: true }))

describe('sync route isolation', () => {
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
