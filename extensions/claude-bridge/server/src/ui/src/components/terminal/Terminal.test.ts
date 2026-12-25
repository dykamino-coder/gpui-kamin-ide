import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** The hooks of one mounted component, kept across renders. */
const hooks = vi.hoisted(() => ({ slots: [] as any[], next: 0, due: [] as Array<() => void> }))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))
const jsx = vi.hoisted(() => {
  const node = (type: unknown, props: unknown) => ({ type, props })
  return { jsx: node, jsxs: node, jsxDEV: node }
})
vi.mock('preact/jsx-runtime', () => jsx)
vi.mock('preact/jsx-dev-runtime', () => jsx)
vi.mock('preact/hooks', () => {
  const slot = (make: () => object): any => (hooks.slots[hooks.next++] ??= make())
  const changed = (kept: any, deps: unknown[]) => !kept.deps || deps.some((dep, i) => dep !== kept.deps[i])
  return {
    useRef: (current: unknown) => slot(() => ({ current })),
    useMemo: (make: () => unknown) => slot(() => ({ value: make() })).value,
    useState: (value: unknown) => {
      const kept = slot(() => ({ value }))
      const set = (next: unknown) => (kept.value = typeof next === 'function' ? next(kept.value) : next)
      return [kept.value, set]
    },
    useEffect: (run: () => unknown, deps: unknown[]) => {
      const kept = slot(() => ({}))
      if (!changed(kept, deps)) return
      kept.deps = deps
      hooks.due.push(() => {
        kept.end?.()
        kept.end = run()
      })
    },
  }
})
vi.mock('../dashboard/EngineCards', () => ({ EngineCard: () => null, EngineIcon: () => null }))
vi.mock('./console-view', () => ({
  openConsoleView: async () => ({
    write: () => {},
    clear: (done: () => void) => done(),
    fit: () => ({ cols: 80, rows: 24 }),
    onShown: () => () => {},
    dispose: () => {},
  }),
}))
import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import { ADMIN_ENGINES } from '../../../../core/engine/engines'
import { cases, expectSnapshot, snapshot } from '../../../test-fixtures/engine-snapshots.test-support'
import { browser, receive, stubBrowser } from '../../../test-fixtures/console.test-support'
import { api } from '../../services/api-client'
import { dashboardEngines, requestedTerminalCommand } from '../../signals/engines'
import { EngineCard } from '../dashboard/EngineCards'
import { ConsoleAccount } from './ConsoleAccount'
import { ConsoleToolbar } from './ConsoleToolbar'
import { ConsoleWelcome } from './ConsoleWelcome'
import { ShellGroup } from './ShellGroup'
import { Terminal } from './Terminal'

const INSIDE = new Set<unknown>([ConsoleAccount, ConsoleToolbar, ConsoleWelcome, ShellGroup])

/** Every drawn element of the console after its effects have run. */
function render(): any[] {
  hooks.next = 0
  const drawn: any[] = []
  const visit = (node: any): void => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node || typeof node !== 'object') return
    drawn.push(node)
    visit(INSIDE.has(node.type) ? node.type(node.props) : node.props?.children)
  }
  visit(Terminal())
  hooks.due.splice(0).forEach((run) => run())
  return drawn
}
const button = (label: string) =>
  render().find(({ type, props }) => type === 'button' && [props.title, props.children].flat(2).includes(label))
const click = (label: string) => button(label).props.onClick()
const engineNamed = (id: string) => dashboardEngines.value.find((entry) => entry.id === id)!
async function mount() {
  render()
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(api, 'getEngines').mockResolvedValue({ engines: [] })
  vi.useFakeTimers()
  stubBrowser()
  Object.assign(hooks, { slots: [], next: 0, due: [] })
  dashboardEngines.value = ADMIN_ENGINES.map((entry) => ({
    ...entry,
    capabilities: entry.admin,
    enabled: true,
    cli: { available: true, version: 'fixture', reason: null },
    account: { loggedIn: false, error: null },
  }))
})
afterEach(() => {
  for (const { end } of hooks.slots) end?.()
  requestedTerminalCommand.value = null
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each(cases)(
  '$id/$group/terminal: addressedFirst=$addressedFirst firstCompletesFirst=$firstCompletesFirst',
  async ({ id, group, addressedFirst, firstCompletesFirst }) => {
    dashboardEngines.value = [snapshot(id)]
    await mount()
    // The account panel's state follows the terminal, the refresh and the picked engine.
    hooks.slots.find(({ value }) => value && typeof value === 'object' && 'shown' in value).value.shown = true
    const card = render().find(({ type }) => type === EngineCard)
    const pending: Array<(value: { engines: DashboardEngine[] }) => void> = []
    vi.mocked(api.getEngines).mockImplementation(() => new Promise((resolve) => pending.push(resolve)))
    let manual: Promise<void>
    if (addressedFirst) {
      manual = card.props.refresh()
      vi.advanceTimersByTime(30_000)
    } else {
      vi.advanceTimersByTime(30_000)
      manual = card.props.refresh()
    }
    expect(pending).toHaveLength(2)
    const results = addressedFirst ? [snapshot(id, group), snapshot(id)] : [snapshot(id), snapshot(id, group)]
    for (const index of firstCompletesFirst ? [0, 1] : [1, 0]) {
      pending[index]!({ engines: [results[index]!] })
      await Promise.resolve()
    }
    await manual
    expectSnapshot(dashboardEngines.value[0]!, group)
  },
)

it.each(['picked', 'launched'])('keeps a %s engine when the inventory changes its order', async (by) => {
  const codex = engineNamed('codex')
  const others = dashboardEngines.value.filter((entry) => entry !== codex)
  dashboardEngines.value = [codex, ...others]
  await mount()
  if (by === 'picked') click(codex.displayName)
  click('Usage')
  const { ws } = browser
  expect(ws.url).toContain('engine=codex&command=usage')
  dashboardEngines.value = [...others, codex]
  render()
  expect(button(codex.displayName).props['aria-pressed']).toBe(true)
  expect(ws.close).not.toHaveBeenCalled()
})

it('runs a command asked for before the terminal is ready with the shown engine', async () => {
  dashboardEngines.value = [engineNamed('codex')]
  click('Usage')
  expect(browser.ws).toBeNull()
  await mount()
  expect(browser.ws.url).toContain('engine=codex&command=usage')
  expect(render().some(({ props }) => String(props.children).includes('/status'))).toBe(true)
})

it('ends the CLI of an engine that is picked away or switched off, and leaves a shell alone', async () => {
  const [codex, claude] = [engineNamed('codex'), engineNamed('claude')]
  dashboardEngines.value = [codex, claude]
  await mount()
  click('Usage')
  click(claude.displayName)
  expect(browser.ws.close).toHaveBeenCalledOnce()
  click('Usage')
  const { ws } = browser
  expect(ws.url).toContain('engine=claude')
  dashboardEngines.value = [codex]
  render()
  expect(ws.close).toHaveBeenCalledOnce()
  render()
    .find(({ type }) => type === ShellGroup)
    .props.onOpen()
  expect(browser.ws.url).toContain('/ws/terminal?engine=&command=shell')
  dashboardEngines.value = [claude]
  render()
  expect(browser.ws.close).not.toHaveBeenCalled()
})

it('runs a command asked for on another page once its engine is known', async () => {
  const claude = engineNamed('claude')
  dashboardEngines.value = [engineNamed('codex')]
  await mount()
  requestedTerminalCommand.value = { engine: 'claude', command: 'interactive' }
  render()
  expect(browser.ws).toBeNull()
  dashboardEngines.value = [...dashboardEngines.value, claude]
  render()
  expect(browser.ws.url).toContain('engine=claude&command=interactive')
  expect(requestedTerminalCommand.value).toBeNull()
  expect(button(claude.displayName).props['aria-pressed']).toBe(true)
  expect(browser.ws.close).not.toHaveBeenCalled()
})

it('keeps Exit enabled while connecting and without a CLI, and closes the socket', async () => {
  dashboardEngines.value = dashboardEngines.value.map((entry) => ({
    ...entry,
    cli: { ...entry.cli, available: false },
  }))
  await mount()
  requestedTerminalCommand.value = { engine: 'claude', command: 'interactive' }
  render()
  const commands = render().filter(({ type, props }) => type === 'button' && props.title)
  expect(commands.length).toBeGreaterThan(1)
  for (const { props } of commands) expect(props.disabled, props.title).toBe(props.title !== 'Exit')
  click('Exit')
  expect(browser.ws.close).toHaveBeenCalledOnce()
})

it('shows the state in the toolbar and offers to reconnect after the end', async () => {
  dashboardEngines.value = [engineNamed('codex')]
  await mount()
  expect(render().some(({ type }) => type === ConsoleWelcome)).toBe(true)
  click('Usage')
  browser.ws.onopen()
  receive({ type: 'output', data: 'text' })
  expect(render().some(({ type }) => type === ConsoleWelcome)).toBe(false)
  expect(button('Refresh')).toBeDefined()
  const { ws } = browser
  receive({ type: 'exit', code: 3 })
  expect(render().some(({ props }) => props.children === 'Exited with code 3')).toBe(true)
  click('Reconnect')
  expect(browser.ws).not.toBe(ws)
})
