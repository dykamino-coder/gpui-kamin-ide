// @vitest-environment jsdom
// Real list icon with a controlled Bridge, including late and failed reads.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { CatalogIcon } from './CatalogIcon'

const bridge = vi.hoisted(() => ({ getCatalogIcon: vi.fn() }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
const root = document.createElement('div')
const logo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='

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

it('leaves successful images and misses idle, then follows a new revision', async () => {
  vi.useFakeTimers()
  try {
    const svg = 'data:image/svg+xml;base64,PHN2Zy8+'
    bridge.getCatalogIcon.mockResolvedValueOnce(logo).mockResolvedValueOnce(svg).mockResolvedValue(null)
    const display = (key: string) => render(<>
      <CatalogIcon name="Local" iconKey="local:quiet" />
      <CatalogIcon name="Server" iconKey={key} />
      <CatalogIcon name="Missing" iconKey="missing:quiet" />
    </>, root)
    await act(async () => display('server:first'))
    await act(async () => { await vi.advanceTimersByTimeAsync(185_000) })
    expect(root.querySelectorAll('img')).toHaveLength(2)
    expect(bridge.getCatalogIcon).toHaveBeenCalledTimes(3)
    await act(async () => display('server:withdrawn'))
    expect(root.querySelectorAll('img')).toHaveLength(1)
    await act(async () => display('server:first'))
    expect(root.querySelectorAll('img')).toHaveLength(1)
    expect(bridge.getCatalogIcon).toHaveBeenCalledTimes(5)
  } finally { vi.useRealTimers() }
})

it('drops offscreen images and skips a backlog when scrolling through 1,000 rows', async () => {
  const tiles: Element[] = []
  let notify!: (entries: { target: Element; isIntersecting: boolean }[]) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof notify) { notify = callback }
    observe(tile: Element) { tiles.push(tile) }
    unobserve() {}
  })
  bridge.getCatalogIcon.mockResolvedValue(logo)
  const view = (from: number, count: number, isIntersecting: boolean) =>
    notify(tiles.slice(from, from + count).map(target => ({ target, isIntersecting })))
  try {
    await act(async () => render(<>{Array.from({ length: 1000 }, (_, i) =>
      <CatalogIcon name="Entry" key={i} iconKey={'entry' + i} />)}</>, root))
    expect(bridge.getCatalogIcon).not.toHaveBeenCalled()
    await act(async () => {
      view(0, 996, true)
      view(0, 996, false)
      view(996, 4, true)
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(bridge.getCatalogIcon.mock.calls.length).toBeLessThanOrEqual(8)
    expect(root.querySelectorAll('img')).toHaveLength(4)
    act(() => view(996, 4, false))
    expect(root.querySelectorAll('img')).toHaveLength(0)
  } finally { vi.unstubAllGlobals() }
})
