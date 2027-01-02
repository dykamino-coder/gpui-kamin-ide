//! Перенос идёт по всей полосе, даже если исходная вкладка уже вне экрана.
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { TargetedDragEvent } from 'preact'
import { moveTopTab } from '../../lib/tabs-persist'
import { gap, minPitch, rtl, tabSequence } from './session-tab-window'

const type = 'application/x-workspace-session'
type Drag = TargetedDragEvent<HTMLDivElement>

export function useTabDrag() {
  const [dragged, setDragged] = useState<string | null>(null)
  const frame = useRef<number | null>(null)
  function stop() {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    frame.current = null
  }
  useLayoutEffect(() => stop, [])

  function start(e: Drag, id: string) {
    e.dataTransfer?.setData(type, id)
    setDragged(id)
  }
  function finish() {
    stop()
    setDragged(null)
  }
  function over(e: Drag) {
    if (!e.dataTransfer?.types.includes(type)) return
    e.preventDefault()
    const view = e.currentTarget
    const rect = view.getBoundingClientRect()
    const edge = Math.min(36, rect.width / 4)
    const speed = e.clientX < rect.left + edge ? -1 : e.clientX > rect.right - edge ? 1 : 0
    stop()
    if (!speed) return
    let last = performance.now()
    function advance(now: number) {
      const before = view.scrollLeft
      view.scrollLeft += speed * Math.max(1, Math.min(32, now - last))
      last = now
      frame.current = view.scrollLeft === before ? null : requestAnimationFrame(advance)
    }
    frame.current = requestAnimationFrame(advance)
  }
  function leave(e: Drag) {
    if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) stop()
  }
  function drop(e: Drag) {
    finish()
    const id = e.dataTransfer?.getData(type)
    if (!id) return
    e.preventDefault()
    const view = e.currentTarget
    const rect = view.getBoundingClientRect()
    const x = (rtl(view) ? rect.right - e.clientX : e.clientX - rect.left) + Math.abs(view.scrollLeft)
    const { rows, ordered } = tabSequence.peek()
    const step = (view.querySelector('[role=tab]')?.getBoundingClientRect().width || minPitch - gap) + gap
    const slot = Math.round((x + gap / 2) / step) - (rows.length - ordered.length)
    const beside = ordered[Math.max(0, slot)] ?? ordered.at(-1)
    if (beside) moveTopTab(id, beside.id, slot >= ordered.length)
  }
  return { dragged, start, finish, over, leave, drop }
}
