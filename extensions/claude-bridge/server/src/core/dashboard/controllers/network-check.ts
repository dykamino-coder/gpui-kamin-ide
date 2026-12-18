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
  api.get('/api/dashboard/network-check/custom', (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    return c.json(service.getCustom())
  })
  api.post('/api/dashboard/network-check/custom', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    const body = (await c.req.json().catch(() => null)) as { address?: unknown } | null
    if (typeof body?.address !== 'string') return c.json({ error: 'Enter a host, host:port or an http(s) URL.' }, 400)
    try {
      const answer = await service.startCustom(body.address)
      return 'error' in answer ? c.json(answer, 400) : c.json(answer, 202)
    } catch {
      return c.json({ error: 'Unable to start the address check' }, 500)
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
