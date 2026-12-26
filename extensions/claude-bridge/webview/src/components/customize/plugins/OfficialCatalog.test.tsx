// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PluginsPanel } from './PluginsPanel'

const official = { name: 'claude-plugins-official', isAnthropicOfficial: true, source: {} }
const bridge = vi.hoisted(() => ({
  onPluginsBrowseProgress: () => () => {},
  onMarketplaceUpdated: () => () => {},
  listInstalledPlugins: async (): Promise<object[]> => [],
  addMarketplace: vi.fn(),
  listMarketplaces: vi.fn(),
  browseMarketplace: vi.fn(),
}))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
const root = document.createElement('div')
const button = (label: string) => [...root.querySelectorAll('button')].find(b => b.textContent!.includes(label))!
const openTab = () => root.querySelector('[aria-label="Plugin views"] [aria-pressed=true]')!.textContent

beforeEach(async () => {
  localStorage.clear()
  bridge.listMarketplaces.mockResolvedValue([])
  bridge.browseMarketplace.mockResolvedValue([{ name: 'commit-commands', marketplace: official.name, counts: {} }])
  bridge.addMarketplace.mockImplementation(async () => {
    bridge.listMarketplaces.mockResolvedValue([official])
    return { name: official.name }
  })
  await act(async () => render(<PluginsPanel />, root))
})
afterEach(() => act(() => render(null, root)))

it('offers the catalogue of Anthropic where it is missing, and says why it was not added', async () => {
  await act(async () => button('By Anthropic').click())
  await vi.waitFor(() => expect(button('Add the catalogue')).toBeTruthy())
  bridge.addMarketplace.mockRejectedValueOnce(new Error('github.com did not answer'))
  await act(async () => button('Add the catalogue').click())
  await vi.waitFor(() => expect(root.querySelector('[role=alert]')?.textContent).toContain('github.com did not answer'))
  await act(async () => button('Add the catalogue').click())
  await vi.waitFor(() => expect(root.textContent).toContain('Commit commands'))
  expect(bridge.addMarketplace).toHaveBeenLastCalledWith(null, 'anthropics/claude-plugins-official', null)
})

it('opens the tab that lists the new marketplace, not the one it was added from', async () => {
  await act(async () => button('Personal').click())
  await act(async () => root.querySelector<HTMLButtonElement>('[aria-label="Add plugin or marketplace"], [title="Add plugin or marketplace"]')!.click())
  await act(async () => button('Add marketplace from GitHub').click())
  const address = root.querySelector<HTMLInputElement>('input[placeholder^="owner/repo"]')!
  act(() => { address.value = 'anthropics/claude-plugins-official'; address.dispatchEvent(new Event('input', { bubbles: true })) })
  await act(async () => [...root.querySelectorAll('button')].find(b => b.textContent!.trim() === 'Add')!.click())
  await vi.waitFor(() => expect(root.textContent).toContain('Commit commands'))
  expect(openTab()).toBe('By Anthropic')
})