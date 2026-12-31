// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { McpCell } from '../compatibility/compat-cells'
import { ConnectorDetail } from './ConnectorDetail'
import detailStyles from './ConnectorDetail.module.css'
import { ConnectorItem } from './ConnectorItem'
import { ConnectorStatusDot } from './ConnectorStatusDot'
import light from '../../ui/WaitingLight.module.css'
import dot from './ConnectorStatusDot.module.css'

vi.mock('../../../hooks/useBridge', () => ({
  useBridge: () => ({ getMcpTestLog: async () => [], onMcpTestLog: () => () => {} }),
}))
const root = document.createElement('div')
afterEach(() => render(null, root))

// Its tools work; only the list of its prompts did not come.
const warning = 'Not read: prompts (timed out)'
const server: ExternalMcpServerInfo = {
  id: 's', name: 'design', type: 'stdio', command: 'node', enabled: true, status: 'connected', tools: ['a', 'b'], warning,
}
const dots = () => [...root.querySelectorAll(`.${light.dot}`)].map(element => element.className)

it('only animates the dot while testing or connecting', () => {
  for (const status of ['testing', 'connecting', 'connected', 'onDemand', 'disconnected', 'error'] as const) {
    render(<ConnectorStatusDot status={status} />, root)
    const busy = status === 'testing' || status === 'connecting'
    expect(root.querySelector(`.${light.dot}`)!.classList.contains(light.activeDot)).toBe(busy)
  }
})

it('a connector with an unread list stays connected in its row, with its tools counted', () => {
  render(<ConnectorItem server={server} isActive={false} onClick={() => {}} />, root)
  expect(dots()).toEqual([`${light.dot} ${dot.connected}`])
  expect(root.textContent).toBe('design2 tools · Not everything was read')
  expect(root.querySelector('button')!.title).toBe(`design — 2 tools\n${warning}`)
  render(<ConnectorItem server={{ ...server, warning: undefined }} isActive={false} onClick={() => {}} />, root)
  expect(root.textContent).toBe('design2 tools')
})

it('its page says connected and gives the warning on a line of its own', async () => {
  await act(async () => { render(<ConnectorDetail server={server} onRemoved={() => {}} onEdit={() => {}} />, root) })
  expect(dots()).toEqual([`${light.dot} ${dot.connected}`])
  expect(root.querySelector('[role=status]')!.textContent).toBe('connected')
  expect(root.querySelector(`.${detailStyles.warning}`)!.textContent).toBe(warning)
  expect(root.textContent).toContain('Tools (2)')
})

it('the compatibility table says connected too', () => {
  render(<McpCell server={server} />, root)
  expect(root.querySelector('[data-state]')!.getAttribute('data-state')).toBe('connected')
  expect(root.textContent).toBe(`Connected · 2 tools${warning}`)
})
