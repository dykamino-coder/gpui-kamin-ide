// One accessible resize gesture for the browser shell and the plain DOM preview.
// Input follows the pointer directly. Only the small grip fades.
import './divider.css'

type Range = { min: number; max: number; value: number }
type Divider = {
  label: string
  edge: 'left' | 'right' | 'bottom'
  step?: number
  pixelsPerUnit?: () => number
  show: (value: number) => void
  save?: (value: number) => void
}

export function bindDivider(el: HTMLElement, options: Divider, initial: Range) {
  const horizontal = options.edge === 'bottom'
  const sign = options.edge === 'left' ? -1 : 1
  const coordinate = (event: PointerEvent) => horizontal ? event.clientY : event.clientX
  el.classList.add('ws-divider')
  el.setAttribute('role', 'separator')
  el.setAttribute('aria-label', options.label)
  el.setAttribute('aria-orientation', horizontal ? 'horizontal' : 'vertical')
  el.tabIndex = 0

  let { min, max, value } = initial
  let drag: { id: number; origin: number; value: number; scale: number } | undefined
  function announce() {
    el.setAttribute('aria-valuenow', String(+value.toFixed(2)))
    el.setAttribute('aria-valuetext', Math.round(value) + (horizontal ? '% above' : ' px'))
  }
  function sync(next: Range) {
    if (drag) return
    min = next.min
    max = next.max
    value = next.value
    el.setAttribute('aria-valuemin', String(min))
    el.setAttribute('aria-valuemax', String(max))
    announce()
  }
  function change(raw: number) {
    const next = Math.max(min, Math.min(max, raw))
    if (next === value) return false
    value = next
    announce()
    options.show(next)
    return true
  }

  function down(e: PointerEvent) {
    if (drag || e.button !== 0 || e.isPrimary === false) return
    const scale = options.pixelsPerUnit?.() ?? 1
    if (scale <= 0) return
    el.setPointerCapture(e.pointerId)
    drag = { id: e.pointerId, origin: coordinate(e), value, scale }
    el.dataset.dragging = ''
  }
  function move(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return
    const offset = sign * (coordinate(e) - drag.origin)
    change(drag.value + offset / drag.scale)
  }
  function finish(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return
    const original = drag.value
    drag = undefined
    delete el.dataset.dragging
    if (e.type === 'pointercancel') change(original)
    else if (value !== original) options.save?.(value)
  }
  function key(e: KeyboardEvent) {
    if (drag || e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.defaultPrevented) return
    const step = sign * (options.step ?? 20)
    let next: number
    if (e.key === (horizontal ? 'ArrowUp' : 'ArrowLeft')) next = value - step
    else if (e.key === (horizontal ? 'ArrowDown' : 'ArrowRight')) next = value + step
    else if (e.key === 'Home') next = min
    else if (e.key === 'End') next = max
    else return
    e.preventDefault()
    if (change(next)) options.save?.(value)
  }

  sync(initial)
  const controller = new AbortController()
  const config = { signal: controller.signal }
  el.addEventListener('pointerdown', down, config)
  el.addEventListener('pointermove', move, config)
  el.addEventListener('pointerup', finish, config)
  el.addEventListener('pointercancel', finish, config)
  el.addEventListener('lostpointercapture', finish, config)
  el.addEventListener('keydown', key, config)
  return { sync, dispose: () => controller.abort() }
}
