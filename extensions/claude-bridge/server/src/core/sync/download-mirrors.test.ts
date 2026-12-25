import { DuckDBInstance } from '@duckdb/node-api'
import { Hono } from 'hono'
import { expect, it, vi } from 'vitest'
import { registerSettingsRoutes } from '../dashboard/controllers/settings'
import { primeSettingsCache } from '../config/settings'
import { registerDownloadMirrorRoute } from './download-mirrors'

const { requireOwnedToken, getDb } = vi.hoisted(() => ({ requireOwnedToken: vi.fn(), getDb: vi.fn() }))
vi.mock('./access', () => ({ requireOwnedToken }))
vi.mock('../stats/database/lifecycle', () => ({ getDb }))

it('persists admin changes in DuckDB and gives the owner only the current mirror without caching', async () => {
  const database = await DuckDBInstance.create(':memory:')
  const db = await database.connect()
  try {
    getDb.mockResolvedValue(db)
    await db.run('CREATE TABLE settings (key VARCHAR PRIMARY KEY, value VARCHAR)')
    await primeSettingsCache()
    const api = new Hono()
    api.use('*', async (c, next) => {
      if (c.req.header('x-test-role') === 'user') c.set('authKind' as never, 'api' as never)
      await next()
    })
    registerSettingsRoutes(api)
    registerDownloadMirrorRoute(api)
    const read = () => api.request('/api/sync/fixture/download-mirrors')
    const save = (githubReleasesMirror: string | null, role = 'admin') =>
      api.request('/api/dashboard/proxy-settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-test-role': role },
        body: JSON.stringify({ githubReleasesMirror }),
      })
    requireOwnedToken.mockResolvedValueOnce(new Response(null, { status: 403 }))
    expect((await read()).status).toBe(403)
    expect((await save('https://mirror.example/', 'user')).status).toBe(403)
    expect(await (await read()).json()).toEqual({ githubReleasesMirror: null })
    for (const githubReleasesMirror of ['https://mirror.example/', null]) {
      expect((await save(githubReleasesMirror)).status).toBe(200)
      const rows = await db.runAndReadAll("SELECT value FROM settings WHERE key = 'githubReleasesMirror'")
      expect(rows.getRows()).toEqual(githubReleasesMirror ? [[githubReleasesMirror]] : [])
      const response = await read()
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.json()).toEqual({ githubReleasesMirror })
    }
  } finally {
    db.disconnectSync()
    database.closeSync()
  }
})
