// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { AddServerForm } from './AddServerForm'
import { ConnectorsList } from './ConnectorsList'

const api = vi.hoisted(() => ({
  getMcpServers: async () => [],
  onMcpServersChanged: () => () => {},
  addMcpServer: vi.fn(async () => ({ id: 'installed' })),
}))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => api }))
const root = document.createElement('div')
const button = (name: string) => Array.from(root.querySelectorAll('button')).find(b => b.textContent?.trim() === name)!
afterEach(() => {
  render(null, root)
  vi.clearAllMocks()
})

it.each([false, true])('defaults to read-only and requires explicit write selection (write=%s)', async write => {
  const saved = vi.fn()
  await act(async () => { render(<AddServerForm onCancel={vi.fn()} onSaved={saved} />, root) })
  act(() => button('GitHub').click())
  const select = root.querySelector<HTMLSelectElement>('select[aria-label="GitHub tool access"]')!
  expect(select.value).toBe('stdio,--read-only')
  if (write) act(() => {
    select.value = 'stdio'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await act(async () => { button('Save').click() })
  expect(api.addMcpServer).toHaveBeenCalledWith(expect.objectContaining({
    name: 'github', command: 'kamin:github-mcp-server', args: write ? ['stdio'] : ['stdio', '--read-only'],
  }))
  expect(saved).toHaveBeenCalledOnce()
})

it('shows a cached connector apart from errors and disconnected entries', () => {
  const base = { enabled: true, type: 'stdio' as const, status: 'disconnected' as const, tools: ['find'] }
  const onSelect = vi.fn()
  render(<ConnectorsList servers={[
    { ...base, name: 'warm', id: 'w', onDemand: true },
    { ...base, name: 'offline', id: 'o', tools: [] },
    { ...base, name: 'broken', id: 'b', status: 'error', error: 'Check the URL' },
  ]} filter="" selectedId={null} onSelect={onSelect} />, root)
  expect(Array.from(root.querySelectorAll('div'), el => el.textContent)).toContain('On demand · 1 tool')
  expect(root.textContent).toContain('Check the URL')
  expect(root.textContent).toContain('disconnected')
})
