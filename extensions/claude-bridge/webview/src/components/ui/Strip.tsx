// A strip paints two shared plates behind the real targets. Moving the pointer
// never changes the position, dimensions or colour of the selected plate.
import { useLayoutEffect, useRef } from 'preact/hooks'
import styles from './Strip.module.css'

export function Strip({ items, fixed = false }: { items: string; fixed?: boolean }) {
  const anchor = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const layer = anchor.current!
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
      plate.toggleAttribute('data-lit', plate === chosen || !cell.matches('.selected,[aria-selected=true]'))
    }
    const sync = () => {
      const cells = Array.from(strip.querySelectorAll<HTMLElement>(items))
      if (!fixed) place(chosen, cells.find(el => el.matches('.selected,[aria-selected=true]')) ?? null)
      if (over?.matches(":disabled")) over = null
      place(hover, over)
    }
    const enter = (event: PointerEvent) => {
      const cell = (event.target as Element).closest<HTMLElement>(items)
      if (cell?.matches(":disabled")) return leave()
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
    changes.observe(strip, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'aria-selected', 'disabled'] })
    sync()
    return () => {
      changes.disconnect()
      resize?.disconnect()
      strip.removeEventListener('pointerover', enter)
      strip.removeEventListener('pointerleave', leave)
      strip.removeEventListener('pointercancel', leave)
      strip.removeEventListener('scroll', sync, true)
    }
  }, [items, fixed])
  return <div ref={anchor} aria-hidden="true" class={styles.layer}><i /><i /></div>
}
