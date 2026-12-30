// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'
import { PluginCard } from '../plugins/PluginCard'
import { CatalogIcon } from './CatalogIcon'

const bridge = vi.hoisted(() => ({ getCatalogIcon: vi.fn(), getPluginOptionsSchema: vi.fn() }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))

it('retains only the current ten pictures through a full traversal of cards and skills', async () => {
  const root = document.createElement('div')
  const tiles: Element[] = []
  let notify!: (events: { target: Element; isIntersecting: boolean }[]) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof notify) { notify = callback }
    observe(tile: Element) { tiles.push(tile) }
    unobserve() {}
  })
  // Верхняя граница размера ответа. jsdom хранит атрибуты, пиксели проверяет тест хоста.
  bridge.getCatalogIcon.mockImplementation(async (key: string) =>
    'data:image/png;base64,' + key.padEnd(43692, 'A'))
  const visible = (start: number, isIntersecting: boolean) =>
    notify(tiles.slice(start, start + 10).map(target => ({ target, isIntersecting })))
  try {
    for (const count of [100, 1000]) {
      tiles.length = 0
      bridge.getCatalogIcon.mockClear()
      await act(async () => render(<>{Array.from({ length: count }, (_, i) => count === 100
        ? <PluginCard key={i} name={'p' + i} iconKey={'p' + i} marketplace="shop" isInstalled enabled isCached hasOptions onRefresh={vi.fn()} />
        : <CatalogIcon key={i} name={'s' + i} iconKey={'s' + i} />)}</>, root))
      expect(tiles.length).toBe(count)
      expect(bridge.getPluginOptionsSchema).not.toHaveBeenCalled()
      expect(bridge.getCatalogIcon).not.toHaveBeenCalled()
      for (let i = 0; i < count; i += 10) {
        await act(async () => {
          if (i) visible(i - 10, false)
          visible(i, true)
          await new Promise(resolve => setTimeout(resolve, 0))
        })
        const images = [...root.querySelectorAll('img')]
        expect(images.length).toBe(10)
        expect(images.reduce((n, image) => n + image.getAttribute('src')!.length, 0)).toBe(437140)
      }
      act(() => visible(count - 10, false))
      expect(root.querySelectorAll('img')).toHaveLength(0)
      expect(bridge.getCatalogIcon).toHaveBeenCalledTimes(count)
      act(() => render(null, root))
    }
  } finally {
    act(() => render(null, root))
    vi.unstubAllGlobals()
  }
})
