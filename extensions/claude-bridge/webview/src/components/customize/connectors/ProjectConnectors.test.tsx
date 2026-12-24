// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { ConnectorDetail } from './ConnectorDetail'
import { ConnectorsList } from './ConnectorsList'

const api = vi.hoisted(() => ({
  toggleMcpServer: vi.fn(async () => {}), openFolder: vi.fn(),
  getMcpTestLog: async () => [], onMcpTestLog: () => () => {},
}))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => api }))
const root = document.createElement('div')
afterEach(() => {
  render(null, root)
  vi.clearAllMocks()
})

const shared: ExternalMcpServerInfo = {
  id: 's', name: 'shared', type: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: 'secret' }, enabled: false,
  autoDiscovered: true, sourceType: 'project', projectRoot: 'C:\\work\\repo', consent: { key: 'k', given: false },
  status: 'disconnected', tools: [],
}

it('lists a server from the project files apart until it is allowed', () => {
  const show = (server: ExternalMcpServerInfo) =>
    render(<ConnectorsList servers={[server]} filter="" selectedId={null} onSelect={() => {}} />, root)
  show(shared)
  expect(root.textContent).toContain('Starts only after you allow it.')
  expect(root.textContent).not.toContain('Not connected')
  show({ ...shared, enabled: true, consent: { key: 'k', given: true } })
  expect(root.textContent).toContain('Not connected')
  expect(root.textContent).not.toContain('Not allowed yet')
})

it('shows the command and the names of variables, not their values, and starts on Allow', async () => {
  await act(async () => { render(<ConnectorDetail server={shared} onRemoved={() => {}} onEdit={() => {}} />, root) })
  expect(root.querySelector('pre')?.textContent).toBe('node server.js')
  expect(root.textContent).toContain('Environment variables: TOKEN')
  expect(root.textContent).toContain('Project: repo')
  expect(root.textContent).not.toContain('secret')
  const buttons = Array.from(root.querySelectorAll('button'))
  expect(buttons.map(button => button.textContent)).toEqual(['Allow and start'])
  await act(async () => { buttons[0]!.click() })
  expect(api.toggleMcpServer).toHaveBeenCalledWith('s', true)
})