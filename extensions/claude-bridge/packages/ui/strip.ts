// A selected item owns its ground. The pointer travels independently,
// including while it is transparent over the selection. No frame loop.
const selected = '.selected,[aria-selected=true],[aria-pressed=true]'
const disabled = ':disabled,[aria-disabled=true],[hidden]'
const tab = '[role=tab]'
const filter = 'button[aria-pressed]'

// A row of standalone tabs has one Tab stop. A strip containing other actions
// (e.g. close and pin) keeps their normal Tab order and also accepts arrows.
function tabStop(cells: HTMLElement[], focus: EventTarget | null) {
  if (!cells.every(cell => cell.matches('button[role=tab]'))) return
  const available = cells.filter(cell => !cell.matches(disabled))
  const current = available.find(cell => cell === focus)
    ?? available.find(cell => cell.matches(selected)) ?? available[0]
  for (const cell of cells) {
    const index = cell === current ? 0 : -1
    if (cell.tabIndex !== index) cell.tabIndex = index
  }
}

export function bindStrip(layer: HTMLElement, items: string, fixed = false, selection?: { readonly current: HTMLElement | null }): () => void {
  const strip = layer.parentElement!
  const [hover, chosen] = Array.from(layer.children) as [HTMLElement, HTMLElement]
  let over: HTMLElement | null = null
  const cells = () => Array.from(strip.querySelectorAll<HTMLElement>(items))
  const isList = strip.getAttribute('role') === 'tablist'

  function onKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const from = event.target
    if (!(from instanceof HTMLElement) || !from.matches(items)) return
    const kind = from.matches(tab) ? tab : from.matches(filter) ? filter : null
    if (!kind) return
    const list = from.closest('[role=tablist]')
    const vertical = strip.hasAttribute('data-vertical') || list?.getAttribute('aria-orientation') === 'vertical'
    const prev = vertical ? 'ArrowUp' : 'ArrowLeft'
    const next = vertical ? 'ArrowDown' : 'ArrowRight'
    if (![prev, next, 'Home', 'End'].includes(event.key)) return
    const all = cells()
    const enabled = all.filter(cell => cell.matches(kind) && !cell.matches(disabled)
      && cell.closest('[role=tablist]') === list)
    const at = enabled.indexOf(from)
    if (at < 0) return
    const rtl = !vertical && getComputedStyle(from).direction === 'rtl'
    const delta = (event.key === prev) !== rtl ? -1 : 1
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1
      : (at + delta + enabled.length) % enabled.length
    const target = enabled[index]!
    event.preventDefault()
    event.stopPropagation()
    if (isList) tabStop(all, target)
    // Opening a session or applying a filter can have side effects. The
    // focused button's native Enter/Space activation remains the only commit.
    target.focus()
  }
  function restore(event: FocusEvent) {
    if (!(event.relatedTarget instanceof Node) || !strip.contains(event.relatedTarget)) {
      tabStop(cells(), null)
    }
  }

  function place(plate: HTMLElement, origin: DOMRect | null, box: DOMRect | null, lit: boolean, scrolling = false) {
    if (scrolling) plate.removeAttribute('data-ready')
    if (origin && box) {
      const style = plate.style
      if (!scrolling && style.transform && !plate.hasAttribute('data-ready')) plate.setAttribute('data-ready', '')
      const position = 'translate(' + (box.left - origin.left) + 'px, ' + (box.top - origin.top) + 'px)'
      if (style.transform !== position) style.transform = position
      if (style.width !== box.width + 'px') style.width = box.width + 'px'
      if (style.height !== box.height + 'px') style.height = box.height + 'px'
    }
    plate.toggleAttribute('data-lit', lit)
  }

  // The strip can extend to a button outside a scrolling tab list. Keep
  // each ground within the visible part of its tab, even during a scroll.
  function bounds(cell: HTMLElement) {
    const rect = cell.getBoundingClientRect()
    const view = cell.closest('[data-strip-viewport]')
    if (!view || !strip.contains(view)) return rect
    const clip = view.getBoundingClientRect()
    const left = Math.max(rect.left, clip.left)
    const right = Math.min(rect.right, clip.right)
    return new DOMRect(left, rect.top, Math.max(0, right - left), rect.height)
  }

  const sync = (scrolling = false) => {
    // В длинной панели со ссылкой на выбранную строку смена одного значка
    // не должна собирать все строки. Для порядка Tab они всё ещё нужны.
    const all = (fixed || selection) && !isList ? [] : cells()
    const active = fixed ? null : selection ? selection.current
      : all.find(el => !el.hidden && el.matches(selected))
    if (over && (!strip.contains(over) || over.matches(disabled))) over = null
    // Read both destinations together. A width write between reads would
    // make Chromium lay out the strip twice on the same selection change.
    const origin = active || over ? layer.getBoundingClientRect() : null
    const ground = active ? bounds(active) : null
    const pointer = over === active ? ground : (over ? bounds(over) : null)
    if (isList) tabStop(all, document.activeElement)
    place(chosen, origin, ground, !!active, scrolling)
    place(hover, origin, pointer, !!over && !over.matches(selected), scrolling)
  }
  const enter = (event: PointerEvent) => {
    const cell = (event.target as Element).closest<HTMLElement>(items)
    if (cell?.matches(disabled)) return leave()
    if (!cell || cell === over || !strip.contains(cell)) return
    over = cell
    place(hover, layer.getBoundingClientRect(), bounds(cell), !cell.matches(selected))
  }
  const leave = () => { over = null; hover.removeAttribute('data-lit') }
  const scroll = (event: Event) => {
    // The layer scrolls with its own strip. A nested tab scroller moves
    // relative to that layer and needs updated coordinates.
    if (event.target === strip) return
    // Scrolling already moves the item. Do not chase it with a second animation.
    sync(true)
  }
  strip.addEventListener('keydown', onKey)
  if (isList) strip.addEventListener('focusout', restore)
  strip.addEventListener('pointerover', enter)
  strip.addEventListener('pointerleave', leave)
  strip.addEventListener('pointercancel', leave)
  strip.addEventListener('scroll', scroll, true)
  const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => sync()) : undefined
  resize?.observe(strip)
  const changes = new MutationObserver(() => sync())
  changes.observe(strip, { subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['class', 'aria-selected', 'aria-pressed', 'aria-disabled', 'disabled', 'hidden'] })
  sync()
  return () => {
    changes.disconnect()
    resize?.disconnect()
    strip.removeEventListener('keydown', onKey)
    strip.removeEventListener('focusout', restore)
    strip.removeEventListener('pointerover', enter)
    strip.removeEventListener('pointerleave', leave)
    strip.removeEventListener('pointercancel', leave)
    strip.removeEventListener('scroll', scroll, true)
  }
}
