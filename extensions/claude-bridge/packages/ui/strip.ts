// A selected item owns its ground. Hover travels independently, including
// while it is transparent over the selection. No polling or frame loop.
const selected = '.selected,[aria-selected=true],[aria-pressed=true]'
const disabled = ':disabled,[aria-disabled=true]'

export function bindStrip(layer: HTMLElement, items: string, fixed = false): () => void {
  const strip = layer.parentElement!
  const [hover, chosen] = Array.from(layer.children) as [HTMLElement, HTMLElement]
  let over: HTMLElement | null = null
  const place = (plate: HTMLElement, cell: HTMLElement | null) => {
    if (!cell || !strip.contains(cell)) {
      plate.removeAttribute('data-lit')
      return
    }
    if (plate.style.transform) plate.setAttribute('data-ready', '')
    const a = layer.getBoundingClientRect()
    const b = cell.getBoundingClientRect()
    plate.style.transform = 'translate(' + (b.left - a.left) + 'px,' + (b.top - a.top) + 'px)'
    plate.style.width = b.width + 'px'
    plate.style.height = b.height + 'px'
    plate.toggleAttribute('data-lit', plate === chosen || !cell.matches(selected))
  }
  const sync = () => {
    if (!fixed) {
      const cells = Array.from(strip.querySelectorAll<HTMLElement>(items))
      place(chosen, cells.find(el => el.matches(selected)) ?? null)
    }
    if (over && (!strip.contains(over) || over.matches(disabled))) over = null
    place(hover, over)
  }
  const enter = (event: PointerEvent) => {
    const cell = (event.target as Element).closest<HTMLElement>(items)
    if (cell?.matches(disabled)) return leave()
    if (!cell || cell === over || !strip.contains(cell)) return
    over = cell
    place(hover, cell)
  }
  const leave = () => { over = null; place(hover, null) }
  strip.addEventListener('pointerover', enter)
  strip.addEventListener('pointerleave', leave)
  strip.addEventListener('pointercancel', leave)
  strip.addEventListener('scroll', sync, true)
  const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : undefined
  resize?.observe(strip)
  const changes = new MutationObserver(sync)
  changes.observe(strip, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-selected', 'aria-pressed', 'aria-disabled', 'disabled'] })
  sync()
  return () => {
    changes.disconnect()
    resize?.disconnect()
    strip.removeEventListener('pointerover', enter)
    strip.removeEventListener('pointerleave', leave)
    strip.removeEventListener('pointercancel', leave)
    strip.removeEventListener('scroll', sync, true)
  }
}
