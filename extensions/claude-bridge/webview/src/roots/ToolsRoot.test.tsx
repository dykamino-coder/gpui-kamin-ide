// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { activePlan } from '../signals/plan'
import { activeTodos } from '../signals/todos'
import { ToolsRoot } from './ToolsRoot'

vi.mock('../hooks/useInit', () => ({ useInit: () => {} }))
vi.mock('../hooks/useBridgeListeners', () => ({ useBridgeListeners: () => {} }))
vi.mock('../components/terminal/TerminalPanel', () => ({ TerminalPanel: () => null }))
vi.mock('../components/agent-tiles/AgentsToolPanel', () => ({ AgentsToolPanel: () => null }))
vi.mock('../components/tool-usage/ToolsUsagePanel', () => ({ ToolsUsagePanel: () => null }))

afterEach(() => {
  act(() => render(null, document.body))
  vi.restoreAllMocks()
})

it.each(['Console', 'Agents', 'ToolsUsage', 'Plan', 'Todos'])('%s reads only the task list it displays', section => {
  history.replaceState(null, '', '/claudeBridge' + section + 'View')
  const plan = vi.spyOn(activePlan, 'value', 'get')
  const todos = vi.spyOn(activeTodos, 'value', 'get')
  act(() => render(<ToolsRoot />, document.body))
  expect(plan.mock.calls.length > 0).toBe(section === 'Plan')
  expect(todos.mock.calls.length > 0).toBe(section === 'Todos')
  if (section === 'Plan') expect(document.body.textContent).toContain('No active plan.')
  if (section === 'Todos') expect(document.body.textContent).toContain('No todos yet.')
})
