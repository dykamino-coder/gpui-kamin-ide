// A long chat laid out as a browser does it: rows of one height, spacers of the
// height they are given, a panel that clamps its scroll. For tests of the whole view.
import { act } from 'preact/test-utils'
import { vi } from 'vitest'

const VIEW = 900

export const row = (n: number) => ({
  type: 'user', uuid: 'q' + n, _pos: n * 100, _posEnd: n * 100 + 100, timestamp: new Date(1.8e12 + n * 1000).toISOString(),
  message: { role: 'user' as const, content: 'Question ' + n },
})
export const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => row(from + i))

export function longChat() {
  const panel = document.createElement('div')
  const root = document.createElement('div')
  panel.className = 'chat-panel'
  panel.append(root)
  document.body.append(panel)
  let rowHeight = 80
  let resized: (() => void)[] = []

  const boxes = () => [...root.querySelectorAll<HTMLElement>('[data-window-start],[data-window-end],[data-history-index]')]
  const heightOf = (el: HTMLElement) => el.dataset.historyIndex === undefined ? parseFloat(el.style.height) || 0 : rowHeight
  /** The room after the list. */
  const rest = () => root.lastElementChild as HTMLElement | null
  const contentHeight = () => boxes().reduce((sum, el) => sum + heightOf(el), parseFloat(rest()?.style.height ?? '') || 0)
  const topOf = (el: HTMLElement) => {
    let top = -panel.scrollTop
    for (const box of boxes()) {
      if (box === el) break
      top += heightOf(box)
    }
    return top
  }

  return {
    panel, root,
    /** The keys of the rows on the screen. */
    visible: () => boxes().filter(el => el.dataset.historyIndex !== undefined && topOf(el) + rowHeight > 0 && topOf(el) < VIEW)
      .map(el => el.dataset.rowKey ?? el.querySelector<HTMLElement>('[data-row-key]')?.dataset.rowKey),
    /** Frames of a page whose list tells its observers of each new height. */
    frames(count: number): void {
      for (let i = 0; i < count; i++) act(() => {
        vi.advanceTimersByTime(17)
        for (const tell of resized) tell()
      })
    },
    layOut(height = 80): void {
      rowHeight = height
      let top = 0
      Object.defineProperty(panel, 'scrollTop', {
        configurable: true,
        get: () => Math.min(top, Math.max(0, contentHeight() - VIEW)),
        set: (n: number) => { top = Math.max(0, Math.min(n, contentHeight() - VIEW)) },
      })
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(VIEW)
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => Math.max(VIEW, contentHeight()))
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this === rest()) return { bottom: contentHeight() - panel.scrollTop } as DOMRect
        const box = this.closest<HTMLElement>('[data-window-start],[data-window-end],[data-history-index]')
        const y = box && root.contains(box) ? topOf(box) : 0
        return { top: y, bottom: y + (box ? heightOf(box) : VIEW), height: box ? heightOf(box) : VIEW } as DOMRect
      })
      resized = []
      vi.stubGlobal('ResizeObserver', class {
        tell: () => void
        constructor(notify: (boxes: object[]) => void) { this.tell = () => notify([{ contentRect: { height: VIEW } }]) }
        observe() { if (!resized.includes(this.tell)) resized.push(this.tell) }
        unobserve() {}
        disconnect() { resized = resized.filter(tell => tell !== this.tell) }
      })
    },
  }
}
