// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { PluginsPanel } from './PluginsPanel'

const bridge = vi.hoisted(() => ({
  onPluginsBrowseProgress: () => () => {},
  onMarketplaceUpdated: () => () => {},
  listInstalledPlugins: vi.fn(async (): Promise<object[]> => []),
  getPluginOptionsSchema: async () => null,
  updateExtension: vi.fn(),
  listMarketplaces: vi.fn(),
  browseMarketplace: vi.fn(),
}))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
const root = document.createElement('div')
const button = (label: string) => [...root.querySelectorAll('button')].find(b => b.textContent!.includes(label))!
afterEach(() => act(() => render(null, root)))

it('tells a marketplace that failed to load from an empty one', async () => {
  bridge.listMarketplaces.mockResolvedValue([{ name: 'claude-plugins-official', isAnthropicOfficial: true, source: {} }])
  bridge.browseMarketplace.mockRejectedValueOnce(new Error('repository not found')).mockResolvedValueOnce([])
  await act(async () => render(<PluginsPanel />, root))
  await act(async () => button('Anthropic').click())
  await vi.waitFor(() => expect(root.querySelector('[role=alert]')?.textContent).toContain('repository not found'))
  expect(root.textContent).not.toContain('No plugins found')
  await act(async () => button('Retry').click())
  await vi.waitFor(() => expect(root.textContent).toContain('No plugins found'))
  expect(root.querySelector('[role=alert]')).toBeNull()
})

it('lists every installed plugin, those turned off after the rest and marked', async () => {
  const plugin = (name: string, enabled: boolean) => ({ name, enabled, marketplace: 'demo', version: '1.0.0', isCached: false })
  bridge.listInstalledPlugins.mockResolvedValue([plugin('alpha', false), plugin('beta', true), plugin('alpha-two', false), plugin('gamma-alpha', true)])
  await act(async () => render(<PluginsPanel />, root))
  const tabs = root.querySelector('[aria-label="Plugin views"]')!
  expect(tabs.querySelector('[aria-pressed=true]')!.textContent).toBe('Installed')
  const names = () => [...root.querySelectorAll('span')].map(span => span.textContent!).filter(text => /alpha|beta/i.test(text))
  await vi.waitFor(() => expect(names()).toEqual(['Beta', 'Gamma alpha', 'Alpha', 'Alpha two']))
  expect([...root.querySelectorAll('span')].filter(span => span.textContent === 'Disabled')).toHaveLength(2)
  const search = root.querySelector('input')!
  act(() => { search.value = 'alpha'; search.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(names()).toEqual(['Gamma alpha', 'Alpha', 'Alpha two'])
})

it('says why the installed plugins could not be read, and keeps those it has', async () => {
  const plugin = { name: 'beta', enabled: true, marketplace: 'gone', version: '1.0.0' }
  const alert = () => root.querySelector('[role=alert]')?.textContent
  localStorage.clear()
  bridge.listInstalledPlugins.mockRejectedValueOnce(new Error('installed_plugins.json could not be read')).mockResolvedValueOnce([plugin])
  await act(async () => render(<PluginsPanel />, root))
  await vi.waitFor(() => expect(alert()).toContain('installed_plugins.json could not be read'))
  expect(root.textContent).not.toContain('No plugins installed')
  await act(async () => button('Retry').click())
  await vi.waitFor(() => expect(root.textContent).toContain('Beta'))
  expect(alert()).toBeUndefined()

  act(() => render(null, root))
  bridge.listInstalledPlugins.mockRejectedValueOnce(new Error('busy'))
  await act(async () => render(<PluginsPanel />, root))
  await vi.waitFor(() => expect(alert()).toContain('busy'))
  expect(root.textContent).toContain('Beta')
})

it('what an update came to stays on its card while the list is read again', async () => {
  bridge.listInstalledPlugins.mockClear()
  bridge.listInstalledPlugins.mockResolvedValue([{ name: 'beta', enabled: true, marketplace: 'local', version: '1.0.0', isCached: true }])
  bridge.updateExtension.mockResolvedValue({ item: { version: '1.0.0' }, server: { state: 'accepted' }, version: '1', unchanged: true })
  await act(async () => render(<PluginsPanel />, root))
  await vi.waitFor(() => expect(button('Update')).toBeTruthy())
  await act(async () => button('Update').click())
  await vi.waitFor(() => expect(bridge.listInstalledPlugins).toHaveBeenCalledTimes(2))
  expect(root.textContent).toContain('This is the latest version, 1.0.0.')
})

it('says that no plugin is installed', async () => {
  bridge.listInstalledPlugins.mockResolvedValue([])
  await act(async () => render(<PluginsPanel />, root))
  await vi.waitFor(() => expect(root.textContent).toContain('No plugins installed.'))
})
