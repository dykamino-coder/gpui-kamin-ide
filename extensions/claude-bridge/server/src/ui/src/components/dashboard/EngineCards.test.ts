import { beforeEach, expect, it, vi } from 'vitest'
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import { ADMIN_ENGINES } from '../../../../core/engine/engines'
vi.mock('../shared/Strip', () => ({ Strip: 'strip' }))
vi.mock('preact/jsx-runtime', () => ({
  Fragment: 'fragment',
  jsx: (type: unknown, props: unknown) => ({ type, props }),
  jsxs: (type: unknown, props: unknown) => ({ type, props }),
}))
vi.mock('preact/jsx-dev-runtime', () => ({
  Fragment: 'fragment',
  jsxDEV: (type: unknown, props: unknown) => ({ type, props }),
}))
vi.mock('preact/compat', () => ({
  useState: (value: unknown) => [value, vi.fn()],
  useEffect: vi.fn(),
  useRef: (value: unknown) => ({ current: value }),
}))
vi.mock('./CodexAccountCard', async (original) => {
  const module = await original<typeof import('./CodexAccountCard')>()
  return { ...module, useDeviceAccount: vi.fn(module.useDeviceAccount) }
})
vi.mock('../../router', () => ({ navigateToConsole: vi.fn() }))
import { EngineCard } from './EngineCard'
import { EngineCards, EngineCardsView } from './EngineCards'
import { engineCardState, engineInventoryItems, engineDetailItems } from './engine-facts'
import { asked } from '../../signals/ask'
import { confirmSignOut, useDeviceAccount } from './CodexAccountCard'
import { api } from '../../services/api-client'
import { EngineFilterTabs } from './engine'
import { dashboardEngines, requestedTerminalCommand } from '../../signals/engines'
import { serverStatus } from '../../signals/server'
import { engineTokensTooltip } from '../layout/user-engine-lines'
import type { UserSummary } from '../../services/api-client'
import { cases, snapshot, expectSnapshot, newer, older } from '../../../test-fixtures/engine-snapshots.test-support'

type Node = { type: string | ((props: any) => unknown); props: any }
function nodes(node: any): Node[] {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap(nodes)
  if (typeof node.type === 'function') return nodes(node.type(node.props))
  return [node, ...nodes(node.props?.children)]
}
function text(node: any): string {
  if (node == null || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(text).join('')
  if (typeof node !== 'object') return String(node)
  return text(typeof node.type === 'function' ? node.type(node.props) : node.props?.children)
}
let engines: DashboardEngine[]
const refresh = vi.fn(async () => {})
const view = (overrides = {}) => EngineCardsView({ engines, loading: false, error: null, refresh, ...overrides })

it.each(ADMIN_ENGINES.map(({ id }) => id))('%s displays an inert account launcher warning in the admin card', (id) => {
  const engine = engines.find((entry) => entry.id === id)!
  engine.cli = { available: true, version: '1.2', reason: null, warning: 'Legacy CLI excluded from PATH' }
  engine.account.loggedIn = true
  expect(text(EngineCard({ engine, refresh }))).toContain('Legacy CLI excluded from PATH')
  expect(engineCardState(engine)).toBe('warning')
})

it('shows each engine its own disk usage from the last server sample', () => {
  const previous = serverStatus.value
  try {
    const byEngine = Object.fromEntries(engines.map((e, i) => [e.id, (i + 1) * 1024]))
    serverStatus.value = {
      chatDisk: {
        byEngine,
        sharedBytes: 2048,
        totalBytes: 8192,
        estimated: false,
        partial: false,
        volume: null,
        measuredAt: '2026-12-15T07:00:00Z',
      },
    }
    engines.forEach((engine, i) => {
      expect(text(EngineCard({ engine, refresh }))).toContain('Chats' + (i + 1) + ' KiB')
    })
  } finally {
    serverStatus.value = previous
  }
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

it.each(cases.flatMap((entry) => [false, true].map((firstForced) => ({ ...entry, firstForced }))))(
  '$id/$group/cards: addressedFirst=$addressedFirst firstCompletesFirst=$firstCompletesFirst firstForced=$firstForced',
  async ({ id, group, addressedFirst, firstCompletesFirst, firstForced }) => {
    dashboardEngines.value = []
    const first = deferred<{ engines: DashboardEngine[] }>()
    const second = deferred<{ engines: DashboardEngine[] }>()
    vi.spyOn(api, 'getEngines').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const controller = EngineCards() as any
    const a = controller.props.refresh(firstForced, addressedFirst ? id : undefined)
    const b = controller.props.refresh(!firstForced, addressedFirst ? undefined : id)
    const result = (forced: boolean) => ({ engines: [snapshot(id, forced ? group : undefined)] })
    if (firstCompletesFirst) {
      first.resolve(result(firstForced))
      await a
      second.resolve(result(!firstForced))
      await b
    } else {
      second.resolve(result(!firstForced))
      await b
      first.resolve(result(firstForced))
      await a
    }
    expectSnapshot(
      dashboardEngines.value.find((engine) => engine.id === id)!,
      group,
    )
  },
)

it.each(ADMIN_ENGINES.map(({ id }) => id))('%s does not offer sign-in beside saved limits with unknown auth', (id) => {
  const engine = engines.find((entry) => entry.id === id)!
  engine.account.loggedIn = null
  engine.details!.accountSnapshot = {
    email: null,
    plan: null,
    errors: [],
    observedAt: null,
    windows: [{ id: 'week', label: 'Weekly limit', scope: 'All models', usedPercent: 12, resetsAt: null }],
  }
  expect(nodes(EngineCard({ engine, refresh })).some((node) => node.props['data-engine-sign-in'])).toBe(false)
})

it.each(ADMIN_ENGINES.map(({ id }) => id))(
  '%s uses the inventory for header, button and limits even when device status disagrees',
  (id) => {
    const engine = engines.find((entry) => entry.id === id)!
    engine.capabilities = { ...engine.capabilities, login: 'device-code' }
    engine.account.loggedIn = true
    engine.details!.accountSnapshot = {
      email: 'current@example.test',
      plan: null,
      windows: [],
      errors: [],
      observedAt: null,
    }
    const device = useDeviceAccount(false, engine)
    vi.mocked(useDeviceAccount).mockReturnValueOnce({ ...device, status: { loggedIn: false } as any })
    const card = EngineCard({ engine, refresh })
    expect(text(card)).toContain('Signed in')
    expect(text(card)).toContain('Sign out')
    expect(text(card)).not.toContain(`Sign in with ${engine.displayName}`)
  },
)

it.each(ADMIN_ENGINES.map(({ id }) => id))('%s reports missing CLI once without a failed limits request', (id) => {
  const engine = engines.find((entry) => entry.id === id)!
  engine.cli = { available: false, version: null, reason: 'CLI is not installed' }
  engine.account = { loggedIn: null, error: 'CLI is not installed' }
  const card = EngineCard({ engine, refresh })
  expect(text(card).match(/CLI is not installed/g)).toHaveLength(1)
  expect(text(card)).not.toContain('Limits request failed')
  expect(text(card)).not.toContain('Sign in to view limits')
})

it('accepts concurrent addressed replies independently and ignores foreign cards', async () => {
  const first = deferred<{ engines: DashboardEngine[] }>()
  const second = deferred<{ engines: DashboardEngine[] }>()
  vi.spyOn(api, 'getEngines').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const controller = EngineCards() as any
  const a = controller.props.refresh(true, engines[0].id)
  const b = controller.props.refresh(true, engines[1].id)
  second.resolve({
    engines: [
      {
        ...engines[1],
        observedAt: { ...engines[1].observedAt, auth: newer },
        account: { loggedIn: true, error: null },
      },
    ],
  })
  await b
  first.resolve({
    engines: [
      {
        ...engines[0],
        observedAt: { ...engines[0].observedAt, auth: newer },
        account: { loggedIn: true, error: null },
      },
      { ...engines[1], enabled: false },
    ],
  })
  await a
  expect(dashboardEngines.value[0].account.loggedIn).toBe(true)
  expect(dashboardEngines.value[1].account.loggedIn).toBe(true)
  expect(dashboardEngines.value[1].enabled).toBe(true)
})

it('does not roll Enabled back when an inventory reply crosses a save', async () => {
  const old = deferred<{ engines: DashboardEngine[] }>()
  const saved = deferred<Awaited<ReturnType<typeof api.setEngineEnabled>>>()
  const updated = engines.map((engine, i) => ({ ...engine, enabled: i === 0 ? false : engine.enabled }))
  const get = vi.spyOn(api, 'getEngines').mockReturnValueOnce(old.promise).mockResolvedValueOnce({ engines: updated })
  vi.spyOn(api, 'setEngineEnabled').mockReturnValueOnce(saved.promise)
  const controller = EngineCards() as any
  const pending = controller.props.refresh()
  nodes(controller)
    .find((node) => node.props.role === 'switch')!
    .props.onClick()
  saved.resolve({ id: engines[0].id, enabled: false, observedAt: newer })
  await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  await vi.waitFor(() => expect(dashboardEngines.value[0].enabled).toBe(false))
  old.resolve({ engines: engines.map((engine) => ({ ...engine })) })
  await pending
  expect(dashboardEngines.value[0].enabled).toBe(false)
})

it('retains saved Enabled when another card replies before its addressed refresh', async () => {
  const first = deferred<{ engines: DashboardEngine[] }>()
  const get = vi.spyOn(api, 'getEngines').mockReturnValueOnce(first.promise)
  vi.spyOn(api, 'setEngineEnabled').mockResolvedValueOnce({ id: engines[0].id, enabled: false, observedAt: newer })
  const controller = EngineCards() as any
  const saving = nodes(controller)
    .find((node) => node.props.role === 'switch')!
    .props.onClick()
  await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(1))
  get.mockResolvedValueOnce({ engines: [engines[1]] })
  await controller.props.refresh(true, engines[1].id)
  first.resolve({ engines: [{ ...engines[0], enabled: false }] })
  await saving
  expect(dashboardEngines.value[0].enabled).toBe(false)
})

it('keeps a full refresh failure from poisoning a newer addressed success', async () => {
  const old = deferred<{ engines: DashboardEngine[] }>()
  vi.spyOn(api, 'getEngines')
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({ engines: [engines[0]] })
  const controller = EngineCards() as any
  const pending = controller.props.refresh()
  await controller.props.refresh(true, engines[0].id)
  old.reject(new Error('Offline'))
  await pending
  expect(dashboardEngines.value[0].account.error).toBeNull()
  expect(dashboardEngines.value[1].account.error).toBeNull()
})

beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  engines = ADMIN_ENGINES.map((engine) => ({
    ...engine,
    id: engine.id,
    displayName: engine.displayName,
    color: engine.color,
    loginCommand: engine.loginCommand,
    accountSource: engine.accountSource,
    runnable: engine.runnable,
    capabilities: engine.admin,
    enabled: engine.runnable && engine.defaultEnabled !== false,
    cli: { available: true, version: 'fixture', reason: null },
    account: { loggedIn: false, error: null },
    observedAt: {
      auth: older,
      quotas: older,
      settings: older,
      statistics: older,
      models: older,
      defaultModel: older,
      cli: older,
      network: older,
    },
    details: {
      models: 4,
      defaultModel: 'fixture-model',
      usage: { inputTokens: 100, outputTokens: 20 },
      network: { proxy: false, tlsVerify: true },
    },
  }))
  dashboardEngines.value = engines
})

it('renders every registry engine with the same rows, icon button and accessible switch', () => {
  // Antigravity reports its last observed sign-in; none observed yet is unknown.
  engines[2].account = { loggedIn: null, error: null }
  const tree = view()
  expect(text(tree)).toContain('Claude')
  expect(text(tree)).toContain('ChatGPT')
  expect(text(tree)).toContain('Antigravity')
  const cards = nodes(tree).filter((n) => n.props['data-engine-card'])
  expect(cards).toHaveLength(engines.length)
  for (const [index, card] of cards.entries()) {
    const rows = engineInventoryItems(engines[index])
    expect(rows.map((row) => row.label)).toEqual(['Status', 'CLI', 'Version', 'Active sessions'])
    for (const row of rows) expect(text(card)).toContain(row.label)
    expect(
      nodes(card)
        .filter((node) => node.type === 'dt')
        .map(text),
    ).toEqual(['Email', 'Plan', 'Models', 'Default model', 'Usage', 'Network'])
    const button = nodes(card).find((node) => node.props['data-engine-sign-in'])
    const note = nodes(card).find((node) => node.props['data-engine-sign-in-note'])
    if (engines[index].enabled) {
      expect(text(button!)).toBe(`Sign in with ${engines[index].displayName}`)
      expect(button!.props['data-primary']).toBe(true)
      expect(nodes(button!).some((node) => node.type === 'i')).toBe(true)
      expect(note).toBeUndefined()
    } else {
      // Switched off: the slot says why instead of a disabled button.
      expect(button).toBeUndefined()
      expect(text(note!)).toBe(`Enable ${engines[index].displayName} to sign in`)
    }
    expect(nodes(card).find((node) => node.type === 'svg')?.props.children).toHaveLength(
      engines[index].icon.paths.length,
    )
    const toggle = nodes(card).find((node) => node.props.role === 'switch')!
    expect(toggle.type).toBe('button')
    expect(toggle.props['aria-checked']).toBe(engines[index].enabled)
    expect(toggle.props['aria-label']).toBe(`Enable ${engines[index].displayName}`)
  }
  const pendingInputs = nodes(tree).filter((n) => n.type === 'input' && n.props.type !== 'checkbox')
  expect(pendingInputs).toHaveLength(0)
  expect(nodes(tree).some((n) => n.type === 'button' && text(n).includes('Sign in with Antigravity'))).toBe(false)
  expect(text(tree)).toContain('Enable Antigravity to sign in')
  expect(engineInventoryItems(engines[2])[0]).toMatchObject({ label: 'Status', value: 'Unknown' })
  expect(text(tree)).toContain('Sign in with Claude')
  // The driver is connected: no "not connected" hint; the engine stays off until enabled.
  expect(text(tree)).not.toContain('terminal driver is not connected yet')
  expect(engines[2].enabled).toBe(false)
  expect(text(tree)).not.toMatch(/ACP|AG-\d+/)
  expect(nodes(tree).filter((n) => n.type === 'input' && n.props.type === 'checkbox')).toHaveLength(0)
})

it('says a value the CLI did not give is not known, in the same data rows for every engine, including zero usage', () => {
  for (const engine of engines) {
    expect(engineDetailItems({ ...engine, details: {} })).toEqual(
      ['Models', 'Default model', 'Usage', 'Network'].map((label) => ({ label, value: 'Not known' })),
    )
    const rows = engineDetailItems({
      ...engine,
      details: {
        models: 0,
        quotas: [{ label: 'Weekly', remaining: 75, limit: 100, unit: '%' }],
        usage: { inputTokens: 0, outputTokens: 0 },
      },
    })
    expect(rows).toEqual([
      { label: 'Models', value: '0' },
      { label: 'Default model', value: 'Not known' },
      { label: 'Usage', value: '0 tokens today' },
      { label: 'Network', value: 'Not known' },
    ])
  }
})

it('keeps every limit and observation visible above one collapsed metadata block for every engine', () => {
  for (const engine of engines) {
    engine.account.loggedIn = true
    engine.details!.accountSnapshot = {
      email: 'admin@example.test',
      plan: 'Pro',
      observedAt: '2026-12-01T12:00:00Z',
      windows: ['5-hour limit', 'Weekly limit'].map((label, i) => ({
        id: String(i),
        label,
        scope: 'All models',
        usedPercent: 23 + i,
        resetsAt: '2026-12-02T12:00:00Z',
      })),
      errors: ['Usage: refresh failed; previous observation retained'],
    }
  }
  for (const card of nodes(view()).filter((n) => n.props['data-engine-card'])) {
    const details = nodes(card).filter((n) => n.type === 'details')
    expect(details).toHaveLength(1)
    expect(details[0].props.open).toBeFalsy()
    expect(text(details[0])).toContain('admin@example.test')
    expect(text(details[0])).not.toContain('5-hour limit')
    expect(nodes(card).filter((n) => n.props.role === 'progressbar')).toHaveLength(2)
    expect(text(card)).toContain('23% used')
    expect(text(card).match(/Observed/g)).toHaveLength(1)
    expect(text(card)).toContain('Usage: refresh failed')
    expect(nodes(card).some((n) => n.type === 'dt' && text(n) === 'Quotas')).toBe(false)
  }
})

it('places missing provider windows after weekly bars in muted text, while request failures stay alerts', () => {
  for (const engine of engines) {
    engine.account.loggedIn = true
    engine.details!.accountSnapshot = {
      email: null,
      plan: null,
      observedAt: null,
      windows: [{ id: 'weekly', label: 'Weekly limit', scope: 'Fable', usedPercent: 34, resetsAt: null }],
      notReported: [
        { id: 'five_hour', label: '5-hour limit', cli: 'Fixture CLI', detail: 'rate_limits.five_hour is null' },
      ],
      errors: ['Usage request failed'],
    }
  }
  for (const card of nodes(view()).filter((n) => n.props['data-engine-card'])) {
    const missing = nodes(card).find((n) => n.props.title === 'rate_limits.five_hour is null')!
    expect(text(missing)).toBe('5-hour limit — not reported by Fixture CLI')
    expect(missing.props.role).toBeUndefined()
    const alerts = nodes(card).filter((n) => n.props.role === 'alert')
    expect(alerts.map(text)).toContain('Usage request failed')
    expect(alerts.map(text).join(' ')).not.toContain('not reported')
    expect(text(card).indexOf('Weekly limit')).toBeLessThan(text(card).indexOf('5-hour limit'))
    expect(text(card)).not.toContain('rate_limits.five_hour')
  }
})

it('asks the same sign-out question for every engine', async () => {
  const answered = confirmSignOut('Antigravity')
  expect(asked.value).toMatchObject({ title: 'Sign out of Antigravity?', action: 'Sign out' })
  asked.value!.answer(false)
  expect(await answered).toBe(false)
})

it.each(ADMIN_ENGINES.map((engine) => engine.id))(
  '%s distinguishes empty success, signed out, expired data and request failure',
  (id) => {
    const engine = engines.find((entry) => entry.id === id)!
    const card = () => nodes(view()).find((node) => node.props['data-engine-card'] === id)!
    engine.account.loggedIn = true
    engine.details!.accountSnapshot = { email: null, plan: 'Plus', observedAt: null, windows: [], errors: [] }
    expect(text(card())).toContain('No limit windows reported by CLI')
    expect(nodes(card()).filter((node) => node.props.role === 'alert')).toHaveLength(0)
    engine.details!.accountSnapshot.errors = ['Usage request failed']
    expect(text(card())).toContain('Usage request failed')
    engine.details!.accountSnapshot.errors = []
    engine.details!.accountSnapshot.windows = [
      { id: 'weekly', label: 'Weekly limit', scope: 'All models', usedPercent: 100, resetsAt: '2000-01-01T00:00:00Z' },
    ]
    expect(text(card())).toContain('Reset passed · Previous observation')
    const progress = nodes(card()).find((node) => node.props.role === 'progressbar')!
    expect(nodes(progress).some((node) => node.props.style?.opacity === 0.4)).toBe(true)
    engine.account.loggedIn = false
    expect(text(card())).toContain('Sign in to view limits')
    expect(nodes(card()).some((node) => node.props.role === 'progressbar')).toBe(false)
  },
)

it('shows loading, missing CLI, signed-out, signed-in and check errors without hiding the engine', async () => {
  expect(text(view({ engines: [], loading: true }))).toContain('Loading engines')
  expect(text(view({ engines: [], error: 'Offline' }))).toContain('Offline')
  engines[0].cli = { available: false, version: null, reason: 'CLI is not installed' }
  expect(text(view())).toContain('CLI is not installed')
  expect(engineCardState(engines[0])).toBe('error')
  expect(engineCardState(engines[1])).toBe('warning')
  engines[1].account.loggedIn = true
  expect(engineCardState(engines[1])).toBe('ok')
  // Every card keeps one account slot in the same place: a signed-in engine offers a
  // secondary Sign out instead of Sign in, a switched-off one says how to sign in.
  const cardsOf = () => nodes(view()).filter((node) => node.props['data-engine-card'])
  const slot = (card: Node) =>
    nodes(card).filter(
      (node) =>
        node.props['data-engine-sign-in'] ||
        node.props['data-engine-sign-out'] ||
        node.props['data-engine-sign-in-note'],
    )
  for (const card of cardsOf()) expect(slot(card)).toHaveLength(1)
  const chatgpt = slot(cardsOf()[1])[0]
  expect(chatgpt.props['data-engine-sign-out']).toBe(true)
  expect(chatgpt.props['data-primary']).toBe(false)
  expect(text(chatgpt)).toBe('Sign out')
  expect(slot(cardsOf()[0])[0].props['data-engine-sign-in']).toBe(true)
  // Antigravity signs out through its console Logout command.
  engines[2].account = { loggedIn: true, error: null }
  engines[2].enabled = true
  const antigravity = slot(cardsOf()[2])[0]
  expect(antigravity.props['data-engine-sign-out']).toBe(true)
  expect(antigravity.props.disabled).toBe(false)
  // One click only asks: a declined question runs nothing.
  requestedTerminalCommand.value = null
  const answer = async (agreed: boolean) => {
    antigravity.props.onClick()
    asked.value!.answer(agreed)
    await new Promise((resolve) => setTimeout(resolve))
  }
  await answer(false)
  expect(requestedTerminalCommand.value).toBeNull()
  await answer(true)
  expect(requestedTerminalCommand.value).toEqual({ engine: 'antigravity', command: 'logout' })
  engines[1].account = { loggedIn: null, error: 'Check failed' }
  expect(engineCardState(engines[1])).toBe('error')
  expect(engineInventoryItems(engines[1])[0]).toMatchObject({ label: 'Status', value: 'Unknown' })
})

it('derives filters and token labels from the server registry and keeps foreign engine totals separate', () => {
  const tabs = nodes(EngineFilterTabs()).filter((n) => n.type === 'button')
  expect(tabs.map(text)).toEqual(['All', 'Claude', 'ChatGPT', 'Antigravity'])
  const summary = { sessions: 1, responses: 2, tokens: { input: 100, output: 5, cacheRead: 0, cacheCreation: 0 } }
  const tooltip = engineTokensTooltip(
    { engines: { antigravity: summary, 'future-engine': summary } } as unknown as UserSummary,
    210,
  )
  expect(tooltip).toContain('Antigravity: 105 tokens')
  expect(tooltip).toContain('future-engine: 105 tokens')
  expect(tooltip).not.toContain('Claude:')
})

it.each(ADMIN_ENGINES.map(({ id }) => id))('%s, switched off, explains sign-in instead of a dead button', (id) => {
  const engine = engines.find((entry) => entry.id === id)!
  engine.enabled = false
  engine.account = { loggedIn: false }
  const card = EngineCard({ engine, refresh })
  expect(nodes(card).find((node) => node.props['data-engine-sign-in'])).toBeUndefined()
  expect(text(nodes(card).find((node) => node.props['data-engine-sign-in-note'])!)).toBe(
    `Enable ${engine.displayName} to sign in`,
  )
})
