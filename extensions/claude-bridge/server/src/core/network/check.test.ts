import { Hono } from 'hono'
import { expect, it, vi } from 'vitest'
import { ADMIN_ENGINES } from '../engine/engines'
import { NetworkCheck, networkInventory, type NetworkInventory } from './check'
import type { NetworkResult } from '../../shared/network-check'
import { registerNetworkCheckRoutes } from '../dashboard/controllers/network-check'

vi.mock('../config/settings', () => ({
  getSetting: () => null,
  getSettingSource: () => 'None',
  injectProxyEnv: () => {},
}))
const transport = { source: 'None', noProxy: '', tlsVerify: true, tlsOptions: () => ({ rejectUnauthorized: true }) }
const currentProxy = () => ({ enabled: false, address: null, source: 'None', applies: false, tlsVerify: true })
const result: NetworkResult = {
  reachable: true,
  stage: 'HTTP',
  code: null,
  error: null,
  status: 401,
  elapsedMs: 1,
  checkedAt: '2026-12-03T00:00:00Z',
  dns: 'Origin resolved',
  tcp: true,
  tls: true,
  certificate: null,
}
const inventory = async (): Promise<NetworkInventory[]> =>
  ADMIN_ENGINES.map((engine) => ({
    id: engine.id,
    name: engine.displayName,
    icon: engine.icon,
    transport,
    endpoints: [{ url: 'https://example.test/', purpose: 'Test model', required: true }],
  }))

it('declares runtime origins for every registry driver without installation services', async () => {
  const groups = await networkInventory()
  expect(groups.map((group) => group.id)).toEqual(ADMIN_ENGINES.map((engine) => engine.id))
  for (const group of groups) {
    expect(group.endpoints.length).toBeGreaterThan(0)
    for (const endpoint of group.endpoints) {
      const url = new URL(endpoint.url)
      expect(url.protocol).toBe('https:')
      expect(url.username).toBe('')
      expect(url.search).toBe('')
      expect(endpoint.purpose).toBeTruthy()
      expect(typeof endpoint.required).toBe('boolean')
    }
  }
})
it('uses identical idle/running/completed row contracts for every registry engine', async () => {
  let release = () => {}
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  const probe = vi.fn(async () => {
    await barrier
    return result
  })
  const service = new NetworkCheck(inventory, probe, 6, 1000, currentProxy)
  const idle = await service.get()
  expect(idle.groups.map((group) => group.rows[0]?.state)).toEqual(ADMIN_ENGINES.map(() => 'idle'))
  const [first, second] = await Promise.all([service.start(), service.start()])
  expect(first.id).toBe(second.id)
  expect((await service.start()).id).toBe(first.id)
  expect(probe).toHaveBeenCalledTimes(ADMIN_ENGINES.length)
  expect(first.groups.every((group) => group.rows[0]?.state === 'running')).toBe(true)
  release()
  await vi.waitFor(() => expect(first.running).toBe(false))
  expect(first.finishedAt).toBeTruthy()
  expect(first.groups.every((group) => group.rows[0]?.result === result && group.rows[0]?.state === 'done')).toBe(true)
  expect((await service.start()).id).not.toBe(first.id)
})
it('limits concurrency and aborts the entire run, including queued addresses', async () => {
  let active = 0
  let peak = 0
  const probe = vi.fn(async (_url, _transport, signal?: AbortSignal) => {
    active++
    peak = Math.max(peak, active)
    if (!signal?.aborted)
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }))
    active--
    return { ...result, reachable: false, code: 'ETIMEDOUT', error: 'Run deadline exceeded' }
  })
  const service = new NetworkCheck(inventory, probe, 1, 30, currentProxy)
  const snapshot = await service.start()
  await vi.waitFor(() => expect(snapshot.running).toBe(false))
  expect(peak).toBe(1)
  expect(probe).toHaveBeenCalledTimes(ADMIN_ENGINES.length)
  expect(snapshot.groups.every((group) => group.rows[0]?.result?.code === 'ETIMEDOUT')).toBe(true)
})
it('summarizes every driver proxy and refreshes settings without rewriting historical routes', async () => {
  let proxy = 'http://user:secret@proxy.test:8080'
  const items = async () =>
    (await inventory()).map((group, index) => ({
      ...group,
      transport: { ...transport, proxy: index === 1 ? proxy : undefined, source: 'Environment: ALL_PROXY' },
    }))
  const service = new NetworkCheck(items, async () => result)
  expect((await service.get()).currentProxy).toMatchObject({ enabled: true, address: 'proxy.test:8080' })
  const snapshot = await service.start()
  await vi.waitFor(() => expect(snapshot.running).toBe(false))
  proxy = ''
  const refreshed = await service.get()
  expect(refreshed.currentProxy.enabled).toBe(false)
  expect(refreshed.groups[1]?.rows[0]?.route.address).toBe('proxy.test:8080')
  expect(JSON.stringify(refreshed)).not.toContain('secret')
})
it('invalidates completed results when account mode changes the origin inventory', async () => {
  let url = 'https://subscription.test/'
  const items = async () =>
    (await inventory()).map((group) => ({ ...group, endpoints: [{ ...group.endpoints[0]!, url }] }))
  const service = new NetworkCheck(items, async () => result, 6, 1000, currentProxy)
  const completed = await service.start()
  await vi.waitFor(() => expect(completed.running).toBe(false))
  expect((await service.get()).id).toBe(completed.id)
  url = 'https://api-key.test/'
  const refreshed = await service.get()
  expect(refreshed.id).toBeNull()
  expect(refreshed.finishedAt).toBeNull()
  expect(
    refreshed.groups.every((group) =>
      group.rows.every((row) => row.url === url && row.state === 'idle' && row.result === null),
    ),
  ).toBe(true)
})
it('exposes only admin GET/POST and coalesces repeated POST requests', async () => {
  let release = () => {}
  const barrier = new Promise<void>((resolve) => {
    release = resolve
  })
  const service = new NetworkCheck(
    inventory,
    async () => {
      await barrier
      return result
    },
    6,
    1000,
    currentProxy,
  )
  const app = new Hono()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-api')) c.set('authKind' as never, 'api' as never)
    await next()
  })
  registerNetworkCheckRoutes(app, service)
  for (const method of ['GET', 'POST'])
    expect((await app.request('/api/dashboard/network-check', { method, headers: { 'x-test-api': '1' } })).status).toBe(
      403,
    )
  const idle = await app.request('/api/dashboard/network-check')
  expect(idle.status).toBe(200)
  const responses = await Promise.all([1, 2].map(() => app.request('/api/dashboard/network-check', { method: 'POST' })))
  expect(responses.map((response) => response.status)).toEqual([202, 202])
  const [first, second] = await Promise.all(responses.map((response) => response.json()))
  expect(first.id).toBe(second.id)
  release()
  await vi.waitFor(async () => expect((await service.get()).running).toBe(false))
})
