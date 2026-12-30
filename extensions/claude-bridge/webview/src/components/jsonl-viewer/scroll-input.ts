const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])

/** Listen only for the lifetime of the displayed segment. */
export function listenForScrollInput(h: HTMLElement, askOlder: () => void, setDragging: (active: boolean) => void) {
  function onWheel(e: WheelEvent): void { if (e.deltaY < 0) askOlder() }
  function onKey(e: KeyboardEvent): void { if (UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)) askOlder() }
  // Only a press on the scroll surface itself (its scrollbar), not on a row.
  function onPointerDown(e: PointerEvent): void {
    if (e.target === h) {
      setDragging(true)
    }
  }
  function onPointerUp(): void { setDragging(false) }
  function onTouchMove(): void { askOlder() }
  h.addEventListener('wheel', onWheel, { passive: true })
  h.addEventListener('keydown', onKey)
  h.addEventListener('pointerdown', onPointerDown)
  h.addEventListener('touchmove', onTouchMove, { passive: true })
  // The drag ends wherever the button is released.
  const doc = h.ownerDocument as Document | undefined
  doc?.addEventListener('pointerup', onPointerUp)
  doc?.addEventListener('pointercancel', onPointerUp)
  doc?.defaultView?.addEventListener('blur', onPointerUp)

  return () => {
    h.removeEventListener('wheel', onWheel)
    h.removeEventListener('keydown', onKey)
    h.removeEventListener('pointerdown', onPointerDown)
    h.removeEventListener('touchmove', onTouchMove)
    doc?.removeEventListener('pointerup', onPointerUp)
    doc?.removeEventListener('pointercancel', onPointerUp)
    doc?.defaultView?.removeEventListener('blur', onPointerUp)
  }
}
