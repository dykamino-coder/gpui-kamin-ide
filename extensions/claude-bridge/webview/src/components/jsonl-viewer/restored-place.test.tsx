// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'
import { restorePlaces, tabScrollMemory } from '../../signals/scroll-memory'
import { useRestoredPlace } from './restored-place'

vi.mock('../../lib/webview-api', () => ({ vscodeApi: { getState: () => ({}) } }))

it('lands an already mounted reader when the host supplies its saved place', () => {
  const root = document.createElement('div')
  const host = document.createElement('div')
  Object.defineProperties(host, { scrollHeight: { value: 1800 }, clientHeight: { value: 500 } })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  function Reader() {
    useRestoredPlace('tab', true, {
      host: () => host, container: { current: null }, pin: vi.fn(), pinned: () => true,
      toEnd: () => { host.scrollTop = 1300 }, placed: vi.fn(), settled: vi.fn(),
    })
    return null
  }
  try {
    act(() => render(<Reader />, root))
    expect(host.scrollTop).toBe(1300)
    act(() => restorePlaces([['tab', { scrollTop: 81, atBottom: false }]]))
    expect(host.scrollTop).toBe(81)
  } finally {
    act(() => render(null, root))
    vi.unstubAllGlobals()
    tabScrollMemory.clear()
  }
})
