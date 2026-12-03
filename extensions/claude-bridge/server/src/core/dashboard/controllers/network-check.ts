import type { Hono } from 'hono'
import { networkCheck } from '../../network/check'
import { denyApiToken } from '../authz'

export function registerNetworkCheckRoutes(api: Hono, service = networkCheck): void {
  api.get('/api/dashboard/network-check', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    try {
      return c.json(await service.get())
    } catch {
      return c.json({ error: 'Unable to load network inventory' }, 500)
    }
  })
  api.post('/api/dashboard/network-check', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    try {
      return c.json(await service.start(), 202)
    } catch {
      return c.json({ error: 'Unable to start network check' }, 500)
    }
  })
}
