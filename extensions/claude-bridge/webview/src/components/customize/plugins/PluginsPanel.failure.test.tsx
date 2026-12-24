// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { PluginsPanel } from './PluginsPanel'

const bridge = vi.hoisted(() => ({
  onPluginsBrowseProgress: () => () => {},
  onMarketplaceUpdated: () => () => {},
  listInstalledPlugins: vi.fn(async () => []),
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
