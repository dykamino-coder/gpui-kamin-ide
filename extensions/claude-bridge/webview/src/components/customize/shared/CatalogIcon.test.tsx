// @vitest-environment jsdom
// Real list icon with a controlled Bridge, including late and failed reads.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { CatalogIcon } from './CatalogIcon'

const bridge = vi.hoisted(() => ({ getCatalogIcon: vi.fn() }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
const root = document.createElement('div')
const logo = 'data:image/png;base64,AA=='

afterEach(() => {
  act(() => render(null, root))
  bridge.getCatalogIcon.mockReset()
})

it('shares a plugin image across rows, preferring a skill icon when available', async () => {
  bridge.getCatalogIcon.mockImplementation(async key => key === 'empty' ? null : logo)
  await act(async () => render(<>
    <CatalogIcon name="Map" iconKey="plugin" />
    <CatalogIcon name="Export" iconKey="empty" pluginIconKey="plugin" pluginName="Map" />
    <CatalogIcon name="Draw" iconKey="own" pluginIconKey="plugin" pluginName="Map" />
  </>, root))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(root.querySelectorAll('img')).toHaveLength(3)
  expect(root.querySelectorAll('[title="Icon from Map"]')).toHaveLength(1)
  expect(bridge.getCatalogIcon.mock.calls.filter(([key]) => key === 'plugin')).toHaveLength(1)
})

it('keeps a monogram when there is no picture, and rejects remote page URLs and outdated results', async () => {
  let finish!: (src: string) => void
  bridge.getCatalogIcon.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce('https://example.test/file')
  await act(async () => render(<CatalogIcon name="First" iconKey="slow" />, root))
  await act(async () => render(<CatalogIcon name="Find layers" iconKey="remote" />, root))
  await act(async () => finish(logo))
  expect(root.querySelector('span')?.dataset.letters).toBe('Fl')
  expect(root.querySelector('img')).toBeNull()
})

it('only shows actual child artwork inside the plugin, without repeating its logo or a monogram', async () => {
  bridge.getCatalogIcon.mockImplementation(async key => key === 'self' ? logo : null)
  await act(async () => render(<>
    <CatalogIcon small ownOnly name="Child" iconKey="blank" pluginIconKey="parent" />
    <CatalogIcon small ownOnly name="Other" iconKey="self" pluginIconKey="parent" />
  </>, root))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(bridge.getCatalogIcon).not.toHaveBeenCalledWith('parent')
  expect(root.querySelector('[data-letters]')).toBeNull()
  expect(root.querySelectorAll('img')).toHaveLength(1)
  expect(root.querySelector('[title="Other"] img')).toBeTruthy()
})
