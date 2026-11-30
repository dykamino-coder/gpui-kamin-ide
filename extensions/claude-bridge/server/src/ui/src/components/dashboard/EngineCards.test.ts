import { beforeEach, expect, it, vi } from 'vitest'
import type { ComponentChildren } from 'preact'
import type { DashboardEngine } from '../../../../shared/dashboard-engines'
import { ADMIN_ENGINES } from '../../../../core/engine/engines'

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
  useRef: () => ({ current: 0 }),
}))
vi.mock('./CodexAccountCard', () => ({
  CodexAccountCard: (props: { title: string; footer: ComponentChildren }) => ({
    type: 'section',
    props: { children: [props.title, props.footer] },
  }),
}))
import { EngineCardsView, engineCardState, engineInventoryItems } from './EngineCards'
import { EngineFilterTabs } from './engine'
import { dashboardEngines } from '../../signals/engines'
import { engineTokensTooltip } from '../layout/user-engine-lines'
import type { UserSummary } from '../../services/api-client'

type Node = { type: string | ((props: any) => unknown); props: any }
function nodes(node: any): Node[] {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap(nodes)
  if (typeof node.type === 'function') return nodes(node.type(node.props))
  return [node, ...nodes(node.props?.children)]
}
function text(node: any): string {
  if (node == null || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(text).join(' ')
  if (typeof node !== 'object') return String(node)
  return text(typeof node.type === 'function' ? node.type(node.props) : node.props?.children)
}
let engines: DashboardEngine[]
const refresh = vi.fn(async () => {})
const renderClaude = vi.fn(
  (engine: DashboardEngine, controls: ComponentChildren) =>
    ({ type: 'section', props: { children: [engine.displayName, controls] } }) as any,
)
const view = (overrides = {}) =>
  EngineCardsView({ engines, loading: false, error: null, refresh, renderClaude, ...overrides })

beforeEach(() => {
  vi.clearAllMocks()
  engines = ADMIN_ENGINES.map((engine) => ({
    id: engine.id,
    displayName: engine.displayName,
    runnable: engine.runnable,
    capabilities: engine.admin,
    enabled: engine.runnable,
    cli: { available: true, version: 'fixture', reason: null },
    account: { loggedIn: false, error: null },
  }))
  dashboardEngines.value = engines
})

it('renders each registry entry with existing account renderers and honest pending sign-in and data', () => {
  const tree = view()
  expect(text(tree)).toContain('Claude')
  expect(text(tree)).toContain('ChatGPT')
  expect(text(tree)).toContain('Antigravity')
  expect(renderClaude).toHaveBeenCalledWith(engines[0], expect.anything(), expect.any(Function))
  expect(text(tree)).toContain('No data yet')
  const pendingInputs = nodes(tree).filter((n) => n.type === 'input' && n.props.type !== 'checkbox')
  expect(pendingInputs).toHaveLength(2)
  expect(pendingInputs.every((n) => n.props.disabled)).toBe(true)
  const login = nodes(tree).find((n) => n.type === 'button' && text(n).includes('AG-8'))!
  expect(login.props.disabled).toBe(true)
  expect(login.props.onClick).toBeUndefined()
  expect(nodes(tree).filter((n) => n.type === 'input' && n.props.type === 'checkbox')).toHaveLength(3)
})

it('shows loading, missing CLI, signed-out, signed-in and check errors without hiding the engine', () => {
  expect(text(view({ engines: [], loading: true }))).toContain('Loading engines')
  expect(text(view({ engines: [], error: 'Offline' }))).toContain('Offline')
  engines[0].cli = { available: false, version: null, reason: 'CLI is not installed' }
  expect(text(view())).toContain('CLI is not installed')
  expect(engineCardState(engines[0])).toBe('error')
  expect(engineCardState(engines[1])).toBe('warning')
  engines[1].account.loggedIn = true
  expect(engineCardState(engines[1])).toBe('ok')
  engines[1].account = { loggedIn: null, error: 'Check failed' }
  expect(engineCardState(engines[1])).toBe('error')
  expect(engineInventoryItems(engines[1])).toContainEqual({ label: 'Sign-in', value: 'Check failed' })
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
