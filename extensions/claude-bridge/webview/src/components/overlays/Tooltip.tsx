import type { JSX } from 'preact'
import { useEffect } from 'preact/hooks'

// Embedded views delegate to their parent so hints can cross iframe edges.
// In native CEF and standalone workspace windows parent === self.
const clocks = new WeakMap<Element, () => { text: string; nextMs: number }>()
export function timedTooltip(read: () => { text: string; nextMs: number }) {
  return (element: HTMLElement | null) => {
    if (!element) return
    clocks.set(element, read)
    return () => { clocks.delete(element) }
  }
}

function postTooltip(text: string, rect?: DOMRect): void {
  try {
    parent.postMessage(
      { __kaminTooltip: true, text, rect: rect ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height } : undefined },
      '*',
    )
  } catch { /* not embedded in a host that handles it — no tooltip */ }
}

function place(box: HTMLElement, rect: DOMRect): void {
  const edge = 4
  const gap = 7
  const { width, height } = box.getBoundingClientRect()
  const x = rect.left + (rect.width - width) / 2
  const above = rect.top - height - gap
  const y = above >= edge ? above : Math.min(rect.bottom + gap, innerHeight - height - edge)
  box.style.left = Math.max(edge, Math.min(x, innerWidth - width - edge)) + 'px'
  box.style.top = Math.max(edge, y) + 'px'
}

export function Tooltip(): JSX.Element | null {
  useEffect(() => {
    const embedded = parent !== window
    let current: Element | null = null
    let box: HTMLElement | undefined
    let timer: number | undefined
    const observer = new MutationObserver(update)
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
      if (current && !current.getClientRects().length) hide()
    })

    function hide(): void {
      if (!current) return
      current = null
      observer.disconnect()
      resize?.disconnect()
      window.clearTimeout(timer)
      box?.remove()
      box = undefined
      if (embedded) postTooltip('')
    }

    function update(): void {
      window.clearTimeout(timer)
      if (!current?.isConnected) return hide()
      const clock = clocks.get(current)?.()
      const text = clock?.text ?? current.getAttribute('data-tooltip')
      if (!text) return hide()
      const rect = current.getBoundingClientRect()
      if (embedded) postTooltip(text, rect)
      else {
        if (!box) {
          box = document.createElement('div')
          box.className = 'js-tooltip'
          box.setAttribute('role', 'tooltip')
          document.body.append(box)
        }
        box.textContent = text
        place(box, rect)
      }
      if (clock && clock.nextMs > 0) timer = window.setTimeout(update, clock.nextMs)
    }

    function enter(e: PointerEvent): void {
      if (e.pointerType === 'touch' || !(e.target instanceof Element)) return
      const target = e.target.closest('[data-tooltip]')
      if (!target || target === current) return
      hide()
      if (!embedded && target.getAttribute('title')) return
      current = target
      observer.observe(target, { attributes: true, attributeFilter: ['data-tooltip'] })
      resize?.observe(target)
      update()
    }
    function leave(e: PointerEvent): void {
      if (e.target === current) hide()
    }
    function key(e: KeyboardEvent): void { if (e.key === 'Escape') hide() }

    document.addEventListener('pointerenter', enter, true)
    document.addEventListener('pointerleave', leave, true)
    document.addEventListener('keydown', key, true)
    window.addEventListener('blur', hide)
    window.addEventListener('resize', hide)
    window.addEventListener('scroll', hide, true)
    document.addEventListener('visibilitychange', hide)
    document.addEventListener('mousedown', hide)

    return () => {
      hide()
      document.removeEventListener('pointerenter', enter, true)
      document.removeEventListener('pointerleave', leave, true)
      document.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', hide)
      window.removeEventListener('resize', hide)
      window.removeEventListener('scroll', hide, true)
      document.removeEventListener('visibilitychange', hide)
      document.removeEventListener('mousedown', hide)
    }
  }, [])
  return null
}
