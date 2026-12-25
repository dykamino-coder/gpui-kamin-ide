import type { Hono } from 'hono'
import { getSetting } from '../config/settings'
import { requireOwnedToken } from './access'

export function registerDownloadMirrorRoute(api: Hono): void {
  api.get('/api/sync/:tokenId/download-mirrors', async (c) => {
    const denied = await requireOwnedToken(c)
    if (denied) return denied
    c.header('Cache-Control', 'no-store')
    return c.json({ githubReleasesMirror: getSetting('githubReleasesMirror') })
  })
}
