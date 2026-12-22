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

function field(name: string) {
  return root.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!
}

it.each(['Context7', 'Playwright', 'Chrome DevTools'])('clears GitHub values when switching to %s', async name => {
  await act(async () => { render(<AddServerForm onCancel={vi.fn()} onSaved={vi.fn()} />, root) })
  act(() => button('GitHub').click())
  expect(field('Command').value).toBe('kamin:github-mcp-server')
  expect(field('Args').readOnly).toBe(true)
  expect(JSON.parse(field('Env vars').value).GITHUB_TOOLSETS).toContain('repos')
  act(() => button(name).click())
  expect(field('Command').value).toBe('npx')
  expect(field('Args').readOnly).toBe(false)
  expect(field('Env vars').value).toBe('')
  expect(field('Env vars').placeholder).not.toMatch(/github|token|ghp_/i)
  expect(root.querySelector('[aria-label="GitHub tool access"]')).toBeNull()
  await act(async () => { button('Save').click() })
  expect(api.addMcpServer).toHaveBeenCalledWith(expect.objectContaining({ command: 'npx', env: undefined }))
})

it('allows an existing Windows executable with spaces, without scheduling the installer', async () => {
  await act(async () => { render(<AddServerForm onCancel={vi.fn()} onSaved={vi.fn()} />, root) })
  act(() => button('GitHub').click())
  const command = field('Command')
  const change = (value: string) => act(() => {
    command.value = value
    command.dispatchEvent(new Event('input', { bubbles: true }))
  })
  change('wrong.exe')
  await act(async () => { button('Save').click() })
  expect(api.addMcpServer).not.toHaveBeenCalled()
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('full path')
  const path = 'C:\\Program Files\\GitHub MCP\\github-mcp-server.exe'
  change(path)
  expect(root.textContent).toContain('will not download or verify')
  await act(async () => { button('Save').click() })
  expect(api.addMcpServer).toHaveBeenCalledWith(expect.objectContaining({ command: path, args: ['stdio', '--read-only'] }))
})

it('rejects malformed proxy values before starting installation', async () => {
  await act(async () => { render(<AddServerForm onCancel={vi.fn()} onSaved={vi.fn()} />, root) })
  act(() => button('GitHub').click())
  const env = field('Env vars')
  act(() => {
    env.value = '{"HTTPS_PROXY":42}'
    env.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => { button('Save').click() })
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('string values')
  expect(api.addMcpServer).not.toHaveBeenCalled()
})

it('identifies a plugin server without repeating the namespace or hiding a startup failure', () => {
  const item = {
    id: 'sample', name: 'plugin:sample@demo:sample', autoDiscovered: true,
    sourceType: 'plugin' as const, pluginName: 'sample', enabled: true, type: 'stdio' as const,
    status: 'error' as const, onDemand: true, error: 'Check profile', tools: ['read'],
  }
  render(<ConnectorsList servers={[item]} filter="" selectedId={null} onSelect={vi.fn()} />, root)
  const row = root.querySelector('button[title]')!
  expect(row.textContent).toContain('Check profile')
  expect(row.textContent).not.toContain('plugin:')
  expect(row.textContent).not.toContain('On demand')
  expect(row.getAttribute('title')).toContain(item.name)
})
