import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import { registerEngineRoutes, engineAdminDeps } from './engines'
import { ADMIN_ENGINES, isAgentEngineId } from '../../engine/engines'
import { LastEnabledEngineError } from '../../engine/engine-enablement'
import { dashboardEngine } from '../../api/schemas'

function fixture(kind?: 'api') {
  const enabled: Record<string, boolean> = { claude: true, codex: true, antigravity: false }
  const deps: typeof engineAdminDeps = {
    cli: vi.fn(async () => ({ available: true, version: 'fixture-1', reason: null })),
    enabled: (id) => enabled[id] ?? false,
    setEnabled: vi.fn(async (id, value) => {
      enabled[id] = value
    }),
    account: vi.fn(async (id) => ({ loggedIn: id === 'claude', error: null })),
    details: vi.fn(async () => ({
      models: 3,
      defaultModel: 'fixture-model',
      network: { proxy: false, tlsVerify: true },
    })),
    usage: vi.fn(async () => ({ inputTokens: 100, outputTokens: 20 })),
    historyModels: vi.fn(async () => 2),
  }
  const app = new Hono()
  if (kind)
    app.use('*', async (c, next) => {
      c.set('authKind' as never, kind as never)
      await next()
    })
  registerEngineRoutes(app, deps)
  const put = (id: string, body: unknown) =>
    app.request(`/api/dashboard/engines/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  return { app, deps, put }
}

describe('registry-driven administrative inventory', () => {
  it.each([null, 'pro'])('uses the limits plan only when account/read has no plan (%s)', async (plan) => {
    const { app, deps } = fixture()
    vi.mocked(deps.account).mockResolvedValue({ loggedIn: true, error: null, snapshot: { email: null, plan } })
    vi.mocked(deps.details).mockResolvedValue({
      accountSnapshot: { email: null, plan: 'plus', windows: [], errors: [], observedAt: '2026-12-03T00:00:00Z' },
    })
    const { engines } = (await (await app.request('/api/dashboard/engines?engine=codex')).json()) as any
    expect(engines[0].details.accountSnapshot.plan).toBe(plan ?? 'plus')
  })
  it.each(ADMIN_ENGINES.map(({ id }) => id))(
    '%s preserves cached clocks for every source group across polls',
    async (id) => {
      const { app, deps } = fixture()
      const source = '2026-12-03T00:00:00.000Z'
      vi.mocked(deps.cli).mockResolvedValue({ available: true, version: '1', reason: null, observedAt: source })
      vi.mocked(deps.account).mockResolvedValue({ loggedIn: true, error: null, observedAt: source })
      vi.mocked(deps.details).mockResolvedValue({
        models: 3,
        defaultModel: 'cached',
        network: { proxy: false },
        observedAt: { quotas: source, models: source, defaultModel: source, network: source },
        accountSnapshot: { email: null, plan: 'plus', windows: [], errors: [], observedAt: source },
      })
      const read = async () =>
        ((await (await app.request(`/api/dashboard/engines?engine=${id}`)).json()) as any).engines[0]
      const first = await read()
      const second = await read()
      for (const group of ['auth', 'quotas', 'models', 'defaultModel', 'cli', 'network']) {
        expect(first.observedAt[group]).toBe(source)
        expect(second.observedAt[group]).toBe(source)
      }
      expect(second.observedAt.settings > first.observedAt.settings).toBe(true)
    },
  )
  it.each(ADMIN_ENGINES.map(({ id }) => id))(
    '%s: an open card shows the models again once its CLI recovers within the catalog cache',
    async (id) => {
      const { mergeEngineObservation } = await import('@kamin/bridge-contracts/engine-observations')
      const { app, deps } = fixture()
      const source = '2026-12-03T00:00:00.000Z'
      vi.mocked(deps.details).mockResolvedValue({
        models: 3,
        defaultModel: 'cached',
        network: { proxy: false },
        observedAt: { quotas: source, models: source, defaultModel: source, network: source },
        accountSnapshot: { email: null, plan: null, windows: [], errors: [], observedAt: source },
      })
      const read = async () =>
        ((await (await app.request(`/api/dashboard/engines?engine=${id}`)).json()) as any).engines[0]
      let card = mergeEngineObservation(undefined, await read())!
      expect(card.details?.defaultModel).toBe('cached')
      // The CLI check fails once: its details are not read at all.
      vi.mocked(deps.cli).mockResolvedValueOnce({ available: false, version: null, reason: 'CLI version check failed' })
      card = mergeEngineObservation(card, await read()) ?? card
      // Back again: the cache answers with the time it was read.
      card = mergeEngineObservation(card, await read()) ?? card
      expect(card.details?.defaultModel).toBe('cached')
      expect(card.details?.network).toEqual({ proxy: false })
      if (ADMIN_ENGINES.find((engine) => engine.id === id)!.admin.models !== 'history')
        expect(card.details?.models).toBe(3)
    },
  )
  it.each(
    ADMIN_ENGINES.flatMap(({ id }) =>
      ['signed-out', 'signed-in-empty', 'signed-in-limits', 'request-error', 'cli-unavailable'].map((state) => ({
        id,
        state,
      })),
    ),
  )('$id / $state survives the controller and public schema', async ({ id, state }) => {
    const { app, deps } = fixture()
    vi.mocked(deps.cli).mockResolvedValue({
      available: state !== 'cli-unavailable',
      version: null,
      reason: state === 'cli-unavailable' ? 'CLI is not installed' : null,
    })
    vi.mocked(deps.account).mockResolvedValue({
      loggedIn: state === 'request-error' ? null : state !== 'signed-out',
      error: state === 'request-error' ? 'Account check failed' : null,
    })
    vi.mocked(deps.details).mockResolvedValue({
      accountSnapshot: {
        email: null,
        plan: null,
        observedAt: null,
        errors: [],
        windows:
          state === 'signed-in-limits'
            ? [{ id: 'week', label: 'Weekly', scope: 'All models', usedPercent: 20, resetsAt: null }]
            : [],
      },
    })
    const response = await app.request(`/api/dashboard/engines?engine=${id}`)
    const { engines } = (await response.json()) as any
    const engine = dashboardEngine.parse(engines[0])
    for (const at of Object.values(engine.observedAt)) expect(Number.isFinite(Date.parse(at))).toBe(true)
    expect(engine.details?.accountSnapshot?.state).toBe(state)
    if (state === 'cli-unavailable') {
      expect(engine.account.error).toBeNull()
      expect(engine.details?.accountSnapshot?.errors).toEqual([])
      expect(deps.account).not.toHaveBeenCalled()
      expect(deps.details).not.toHaveBeenCalled()
    }
  })
  it.each(ADMIN_ENGINES.map(({ id }) => id))(
    '%s keeps source clocks while observing settings independently',
    async (id) => {
      const { app, deps, put } = fixture()
      const auth = '2026-12-03T01:00:00.000Z'
      const quotas = '2026-12-03T00:00:00.000Z'
      vi.mocked(deps.account).mockResolvedValue({
        loggedIn: true,
        error: null,
        observedAt: auth,
        snapshot: { email: 'auth@example.test', plan: 'Max', signInExpiresAt: '2027-01-01T00:00:00Z' },
      })
      vi.mocked(deps.details).mockResolvedValue({
        accountSnapshot: {
          email: 'owner@example.test',
          plan: 'Pro',
          windows: [],
          errors: [],
          observedAt: quotas,
        },
      })
      const read = async () =>
        ((await (await app.request(`/api/dashboard/engines?engine=${id}`)).json()) as any).engines[0]
      const before = await read()
      const saved = (await (await put(id, { enabled: !before.enabled })).json()) as any
      const after = await read()
      expect(before.observedAt.auth).toBe(auth)
      expect(after.observedAt.auth).toBe(auth)
      expect(after.observedAt.quotas).toBe(quotas)
      expect(after.details.accountSnapshot).toMatchObject({
        email: 'auth@example.test',
        plan: 'Max',
        signInExpiresAt: '2027-01-01T00:00:00Z',
      })
      expect(after.enabled).toBe(!before.enabled)
      expect(Date.parse(saved.observedAt)).toBeGreaterThan(Date.parse(before.observedAt.settings))
      expect(Date.parse(after.observedAt.settings)).toBeGreaterThan(Date.parse(saved.observedAt))
      expect(Date.parse(after.observedAt.statistics)).toBeGreaterThan(Date.parse(before.observedAt.statistics))
    },
  )
  it('refreshes only the requested card and preserves the account state through the public schema', async () => {
    const { app, deps } = fixture()
    const response = await app.request('/api/dashboard/engines?force=true&engine=codex')
    const { engines } = (await response.json()) as any
    expect(engines).toHaveLength(1)
    expect(engines[0].id).toBe('codex')
    expect(dashboardEngine.parse(engines[0]).details?.accountSnapshot?.state).toBe('signed-out')
    for (const probe of [deps.cli, deps.account, deps.details]) {
      expect(probe).toHaveBeenCalledTimes(1)
      expect(probe).toHaveBeenCalledWith('codex', true)
    }
    expect((await app.request('/api/dashboard/engines?engine=unknown')).status).toBe(400)
  })
  it('returns every descriptor, account state and capabilities; Antigravity runs only once enabled', async () => {
    const { app } = fixture()
    const res = await app.request('/api/dashboard/engines')
    expect(res.status).toBe(200)
    const { engines } = (await res.json()) as any
    expect(engines.map((e: any) => e.id)).toEqual(ADMIN_ENGINES.map((e) => e.id))
    expect(engines[0].account.loggedIn).toBe(true)
    for (const descriptor of ADMIN_ENGINES) {
      const entry = dashboardEngine.parse(engines.find((engine: any) => engine.id === descriptor.id))
      expect(entry.icon).toEqual(descriptor.icon)
      expect(entry.console).toEqual(descriptor.console)
      expect(entry.icon.paths.length).toBeGreaterThan(0)
      expect(entry.console.commands.every((command) => command.icon && command.label)).toBe(true)
    }
    expect(engines.map((engine: any) => dashboardEngine.parse(engine).accountSource)).toEqual([
      'dashboard-account',
      null,
      null,
    ])
    expect(engines[2]).toMatchObject({
      id: 'antigravity',
      enabled: false,
      runnable: true,
      capabilities: { login: 'terminal', models: 'catalog', quotas: 'available' },
      cli: { available: true, version: 'fixture-1' },
      account: { loggedIn: false },
    })
    expect(isAgentEngineId('antigravity')).toBe(true)
    expect(engines[2].details).toMatchObject({
      models: 3,
      defaultModel: 'fixture-model',
      usage: { inputTokens: 100, outputTokens: 20 },
    })
  })
  it('counts the answered models of an engine whose models are known from history, like a catalog count', async () => {
    const { app, deps } = fixture()
    vi.mocked(deps.details).mockImplementation(async (id) => (id === 'codex' ? { models: 7 } : {}))
    const { engines } = (await (await app.request('/api/dashboard/engines')).json()) as any
    const byId = Object.fromEntries(engines.map((engine: any) => [engine.id, engine.details]))
    expect(byId.claude.models).toBe(2)
    expect(byId.codex.models).toBe(7)
    expect(byId.antigravity.models).toBeUndefined()
    for (const descriptor of ADMIN_ENGINES)
      expect(vi.mocked(deps.historyModels).mock.calls.some(([id]) => id === descriptor.id)).toBe(
        descriptor.admin.models === 'history',
      )
  })
  it('retains missing CLI and account errors as distinct states; refresh reaches the probes', async () => {
    const { app, deps } = fixture()
    vi.mocked(deps.cli).mockResolvedValueOnce({ available: false, version: null, reason: 'CLI is not installed' })
    vi.mocked(deps.account).mockRejectedValueOnce(new Error('private internal detail'))
    const { engines } = (await (await app.request('/api/dashboard/engines?force=true')).json()) as any
    expect(engines[0]).toMatchObject({ cli: { available: false }, account: { loggedIn: null } })
    expect(engines[1].account).toEqual({ loggedIn: null, error: 'Account check failed; try refreshing' })
    expect(deps.cli).toHaveBeenCalledWith('antigravity', true)
  })
  it('awaits state writes and validates input', async () => {
    const { app, put } = fixture()
    expect((await put('antigravity', { enabled: true })).status).toBe(200)
    expect(((await (await app.request('/api/dashboard/engines')).json()) as any).engines[2]).toMatchObject({
      enabled: true,
      runnable: true,
    })
    expect((await put('constructor', { enabled: true })).status).toBe(404)
    expect((await put('codex', { enabled: 'false' })).status).toBe(400)
  })
  it('denies per-user API tokens both inventory and global mutation', async () => {
    const { app, put, deps } = fixture('api')
    expect((await app.request('/api/dashboard/engines')).status).toBe(403)
    expect((await put('claude', { enabled: false })).status).toBe(403)
    expect(deps.cli).not.toHaveBeenCalled()
    expect(deps.setEnabled).not.toHaveBeenCalled()
  })
  it('returns a readable conflict and preserves the inventory when the last engine cannot be disabled', async () => {
    const { app, put, deps } = fixture()
    vi.mocked(deps.setEnabled).mockRejectedValueOnce(new LastEnabledEngineError('codex'))
    const response = await put('codex', { enabled: false })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: 'Cannot disable ChatGPT: at least one runnable engine must remain enabled.',
    })
    const { engines } = (await (await app.request('/api/dashboard/engines')).json()) as any
    expect(engines[1].enabled).toBe(true)
  })
})
