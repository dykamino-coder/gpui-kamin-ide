import { Hono } from 'hono'
import { expect, it, vi } from 'vitest'
import { ADMIN_ENGINES } from '../engine/engines'
import { NetworkCheck, networkInventory, type NetworkInventory } from './check'
import { networkProxyLabel, type NetworkEndpoint, type NetworkResult } from '../../shared/network-check'
import type { NetworkTransport } from './transport'
import { registerNetworkCheckRoutes } from '../dashboard/controllers/network-check'
import { contractMiddleware } from '../api/registry'

vi.mock('../config/settings', () => ({
  getSetting: () => null,
  getSettingSource: () => 'None',
  injectProxyEnv: () => {},
}))
const transport = { source: 'None', noProxy: '', tlsVerify: true, tlsOptions: () => ({ rejectUnauthorized: true }) }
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
    endpoints: [
      {
        url: 'https://example.test/',
        purpose: 'Test model',
        required: true,
        actor: 'server',
        method: 'GET',
        expectedStatuses: [401],
      },
    ],
  }))

it('declares runtime origins for every registry driver without installation services', async () => {
  const groups = await networkInventory()
  expect(groups.map((group) => group.id)).toEqual(ADMIN_ENGINES.map((engine) => engine.id))
  for (const group of groups) {
    expect(group.endpoints.length).toBeGreaterThan(0)
    for (const endpoint of group.endpoints) {
      if (endpoint.notice) {
        expect(endpoint.notice).toBe('Account mode not determined')
        continue
      }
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
  const service = new NetworkCheck(inventory, probe, 6, 1000)
  const idle = await service.get()
  expect(networkProxyLabel(idle)).toBe('Not checked')
  expect(idle.groups.map((group) => group.rows[0]?.state)).toEqual(ADMIN_ENGINES.map(() => 'idle'))
  const [first, second] = await Promise.all([service.start(), service.start()])
  expect(first.id).toBe(second.id)
  expect((await service.start()).id).toBe(first.id)
  await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(ADMIN_ENGINES.length))
  expect(first.groups.every((group) => group.rows[0]?.state === 'running')).toBe(true)
  expect(networkProxyLabel(first)).toBe('Checking routes…')
  release()
  await vi.waitFor(() => expect(first.running).toBe(false))
  expect(first.finishedAt).toBeTruthy()
  expect(networkProxyLabel(first)).toBe('Direct connection')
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
  const service = new NetworkCheck(inventory, probe, 1, 30)
  const snapshot = await service.start()
  await vi.waitFor(() => expect(snapshot.running).toBe(false))
  expect(peak).toBe(1)
  await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(ADMIN_ENGINES.length))
  expect(snapshot.groups.every((group) => group.rows[0]?.result?.code === 'ETIMEDOUT')).toBe(true)
})
it('summarizes actual mixed routes and replaces them only on the next run', async () => {
  let proxy = 'http://user:secret@proxy.test:8080'
  const items = async () =>
    (await inventory()).map((group, index) => ({
      ...group,
      transport: { ...transport, proxy: index === 1 ? proxy : undefined, source: 'Environment: ALL_PROXY' },
    }))
  const service = new NetworkCheck(items, async () => result)
  expect(networkProxyLabel(await service.get())).toBe('Not checked')
  const snapshot = await service.start()
  await vi.waitFor(() => expect(snapshot.running).toBe(false))
  proxy = ''
  const refreshed = await service.get()
  expect(refreshed.currentProxy).toMatchObject({ enabled: true, address: 'proxy.test:8080', mixed: true })
  expect(refreshed.groups[1]?.rows[0]?.route.address).toBe('proxy.test:8080')
  expect(JSON.stringify(refreshed)).not.toContain('secret')
  const next = await service.start()
  await vi.waitFor(() => expect(next.running).toBe(false))
  expect(next.currentProxy).toMatchObject({ enabled: false, applies: false, mixed: false })
  expect(next.groups.every((group) => !group.rows[0]?.route.applies)).toBe(true)
})
it('invalidates completed results when account mode changes the origin inventory', async () => {
  let url = 'https://subscription.test/'
  const items = async () =>
    (await inventory()).map((group) => ({ ...group, endpoints: [{ ...group.endpoints[0]!, url }] }))
  const service = new NetworkCheck(items, async () => result, 6, 1000)
  const completed = await service.start()
  await vi.waitFor(() => expect(completed.running).toBe(false))
  expect((await service.get()).id).toBe(completed.id)
  url = 'https://api-key.test/'
  const refreshed = await service.get()
  expect(refreshed.id).toBeNull()
  expect(refreshed.running).toBe(false)
  expect(networkProxyLabel(refreshed)).toBe('Not checked')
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
it('excludes browser operations and displays unknown account mode without probing it', async () => {
  const items = async () =>
    (await inventory()).map((group) => ({
      ...group,
      endpoints: [
        ...group.endpoints,
        { ...group.endpoints[0]!, actor: 'admin-browser' as const, url: 'https://browser.test/' },
        { ...group.endpoints[0]!, url: '', required: false, notice: 'Account mode not determined' },
      ],
    }))
  const probe = vi.fn(async () => result)
  const service = new NetworkCheck(items, probe)
  const snapshot = await service.start()
  await vi.waitFor(() => expect(snapshot.running).toBe(false))
  expect(probe).toHaveBeenCalledTimes(ADMIN_ENGINES.length)
  expect(
    snapshot.groups.every(
      (group) =>
        group.rows.length === 2 &&
        group.rows[1]?.notice &&
        group.rows[1].state === 'idle' &&
        group.rows[1].result === null,
    ),
  ).toBe(true)
})
it('opens the actual CLI route once per run and closes it after all rows', async () => {
  const close = vi.fn(async () => {})
  const actual = { ...transport, proxy: 'http://127.0.0.1:1234', chain: 'CLI → local streaming proxy → direct' }
  const open = vi.fn(async () => ({ transport: actual, close }))
  const items = async () => (await inventory()).map((group) => ({ ...group, transport: { ...transport, open } }))
  const probe = vi.fn(async (_endpoint: NetworkEndpoint, _transport: NetworkTransport) => result)
  const service = new NetworkCheck(items, probe)
  const snapshot = await service.start()
  await vi.waitFor(() => expect(snapshot.running).toBe(false))
  expect(open).toHaveBeenCalledTimes(ADMIN_ENGINES.length)
  expect(close).toHaveBeenCalledTimes(ADMIN_ENGINES.length)
  expect(probe.mock.calls.every((call) => call[1] === actual)).toBe(true)
  expect(snapshot.groups.every((group) => group.rows[0]?.route.chain === actual.chain)).toBe(true)
  expect(snapshot.currentProxy).toMatchObject({ enabled: true, address: '127.0.0.1:1234' })
  expect((await service.get()).currentProxy).toEqual(snapshot.currentProxy)
})
it('retains a sanitized proxy startup cause', async () => {
  const items = async () =>
    (await inventory()).slice(0, 1).map((group) => ({
      ...group,
      transport: {
        ...transport,
        open: async () => {
          throw new Error('CA file unavailable https://user:secret@proxy.test/?token=secret')
        },
      },
    }))
  const service = new NetworkCheck(items, async () => result)
  const snapshot = await service.start()
  await vi.waitFor(() => expect(snapshot.running).toBe(false))
  expect(snapshot.groups[0]?.rows[0]?.result?.error).toContain('CA file unavailable')
  expect(JSON.stringify(snapshot)).not.toContain('secret')
})
it('allows another start after inventory preparation failed', async () => {
  let fail = true
  const service = new NetworkCheck(
    async () => {
      if (fail) throw new Error('Unavailable')
      return inventory()
    },
    async () => result,
  )
  await expect(service.start()).rejects.toThrow('Unavailable')
  fail = false
  const snapshot = await service.start()
  await vi.waitFor(() => expect(snapshot.running).toBe(false))
  expect(snapshot.id).toBeTruthy()
})
it('bounds interception startup and closes a late proxy handle', async () => {
  let release!: (value: { transport: typeof transport; close: () => Promise<void> }) => void
  const close = vi.fn(async () => {})
  const open = vi.fn(
    () =>
      new Promise<{ transport: typeof transport; close: () => Promise<void> }>((resolve) => {
        release = resolve
      }),
  )
  const items = async () =>
    (await inventory()).slice(0, 1).map((group) => ({ ...group, transport: { ...transport, open } }))
  const service = new NetworkCheck(items, async () => result, 6, 30)
  const snapshot = await service.start()
  await vi.waitFor(() => expect(snapshot.running).toBe(false))
  expect(snapshot.groups[0]?.rows[0]?.result?.code).toBe('ETIMEDOUT')
  release({ transport, close })
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
})

it('summarizes configured proxy plus NO_PROXY=* as a direct connection', async () => {
  const items = async () =>
    (await inventory()).map((group) => ({
      ...group,
      transport: { ...transport, proxy: 'http://proxy.test:8080', noProxy: '*' },
    }))
  const service = new NetworkCheck(items, async () => result)
  const snapshot = await service.start()
  await vi.waitFor(() => expect(snapshot.running).toBe(false))
  expect(snapshot.groups.every((group) => !group.rows[0]?.route.applies)).toBe(true)
  expect(snapshot.currentProxy).toMatchObject({ enabled: false, applies: false, address: null, mixed: false })
})

it('checks a typed address once per engine route and the server route, without replacing the full check', async () => {
  const seen: { url: string; proxy?: string; anyResponse?: boolean; expected: readonly number[] }[] = []
  const proxied = { ...transport, proxy: 'http://proxy.corp:3128', noProxy: '.internal.test' }
  const service = new NetworkCheck(
    async () => (await inventory()).map((group) => ({ ...group, transport: proxied })),
    async (endpoint, used) => {
      seen.push({
        url: endpoint.url,
        proxy: used.proxy,
        anyResponse: endpoint.anyResponse,
        expected: endpoint.expectedStatuses,
      })
      return { ...result, status: 503 }
    },
    6,
    1000,
    () => ({ ...transport, proxy: undefined }),
  )
  await service.start()
  await vi.waitFor(async () => expect((await service.get()).running).toBe(false))
  const full = await service.get()
  expect(await service.startCustom('ftp://example.com')).toEqual({
    error: 'Only http and https addresses can be checked.',
  })
  const started = await service.startCustom('api.internal.test:8443')
  expect('error' in started).toBe(false)
  await vi.waitFor(() => expect(service.getCustom().running).toBe(false))
  const custom = service.getCustom()
  expect(custom.address).toBe('https://api.internal.test:8443/')
  expect(custom.groups.map((group) => group.name)).toEqual(['Custom address'])
  const rows = custom.groups[0]!.rows
  expect(rows.map((row) => row.id)).toEqual([...ADMIN_ENGINES.map((engine) => `custom-${engine.id}`), 'custom-bridge'])
  expect(rows.every((row) => row.method === 'GET' && !row.body && !row.headers && row.anyResponse)).toBe(true)
  // Any HTTP status is a reachable answer for a typed address.
  expect(rows.every((row) => row.state === 'done' && row.result?.status === 503)).toBe(true)
  // The engine routes have a proxy that NO_PROXY bypasses for this host; the route says so.
  expect(rows[0]!.route).toMatchObject({ enabled: true, applies: false, chain: 'CLI → direct (NO_PROXY bypass)' })
  expect(rows.at(-1)!.route).toMatchObject({ enabled: false, applies: false })
  expect(seen.filter((call) => call.url === 'https://api.internal.test:8443/')).toHaveLength(ADMIN_ENGINES.length + 1)
  expect(await service.get()).toBe(full)
})

it('ends a typed-address run at the run deadline and keeps one custom run at a time', async () => {
  const service = new NetworkCheck(
    inventory,
    (_endpoint, _transport, signal) =>
      new Promise((_resolve, reject) =>
        signal!.addEventListener('abort', () => reject(signal!.reason), { once: true }),
      ),
    6,
    20,
  )
  const first = await service.startCustom('slow.example')
  const second = await service.startCustom('other.example')
  expect('error' in second ? null : second.id).toBe('error' in first ? 'x' : first.id)
  await vi.waitFor(() => expect(service.getCustom().running).toBe(false))
  expect(
    service
      .getCustom()
      .groups[0]!.rows.every((row) => row.result?.code === 'ETIMEDOUT' && row.result.reachable === false),
  ).toBe(true)
})

it('serves the typed-address check to admins only and refuses an invalid address with 400', async () => {
  const service = new NetworkCheck(inventory, async () => result, 6, 1000)
  const app = new Hono()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-api')) c.set('authKind' as never, 'api' as never)
    await next()
  })
  // The real contract layer validates every answer, the 400 refusal included.
  app.use('*', contractMiddleware)
  registerNetworkCheckRoutes(app, service)
  const url = '/api/dashboard/network-check/custom'
  const json = (address: unknown) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ address }),
  })
  expect((await app.request(url, { headers: { 'x-test-api': '1' } })).status).toBe(403)
  expect(
    (await app.request(url, { ...json('example.com'), headers: { ...json('').headers, 'x-test-api': '1' } })).status,
  ).toBe(403)
  expect((await (await app.request(url)).json()).id).toBeNull()
  const refused = await app.request(url, json('gopher://example.com'))
  expect(refused.status).toBe(400)
  expect((await refused.json()).error).toMatch(/http and https/)
  expect((await app.request(url, json(42))).status).toBe(400)
  const accepted = await app.request(url, json('example.com'))
  expect(accepted.status).toBe(202)
  expect((await accepted.json()).address).toBe('https://example.com/')
  await vi.waitFor(() => expect(service.getCustom().running).toBe(false))
})
