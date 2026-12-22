// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { observeThumbnail } from './thumbnail-visibility'

afterEach(() => { document.body.innerHTML = ''; vi.unstubAllGlobals() })

it('measures the preload margin from the scroller that holds the image, one observer for each', () => {
  const made: { root?: Element | Document | null; margin?: string; closed: boolean }[] = []
  vi.stubGlobal('IntersectionObserver', class {
    own: (typeof made)[number]
    constructor(_: unknown, options: IntersectionObserverInit) {
      made.push(this.own = { root: options.root, margin: options.rootMargin, closed: false })
    }
    observe() {}
    unobserve() {}
    disconnect() { this.own.closed = true }
  })
  document.body.innerHTML = '<div class="chat-panel"><i></i><i></i></div><b></b>'
  const [first, second] = document.querySelectorAll('i')
  const stops = [first!, second!, document.querySelector('b')!].map(node => observeThumbnail(node, () => {}))
  expect(made).toEqual([
    { root: document.querySelector('.chat-panel'), margin: '300px', closed: false },
    { root: null, margin: '300px', closed: false },
  ])
  for (const stop of stops) stop()
  expect(made.every(observer => observer.closed)).toBe(true)
  // A chat drawn again starts its own observer.
  observeThumbnail(first!, () => {})()
  expect(made).toHaveLength(3)
})