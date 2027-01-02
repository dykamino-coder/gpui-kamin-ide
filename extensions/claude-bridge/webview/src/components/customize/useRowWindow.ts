//! Общее окно для дерева и журнала. Позицию задаёт владелец по ключу строки,
//! поэтому добавление или удаление строк сверху не сдвигает читаемую запись.
import { useLayoutEffect, useRef, useState } from 'preact/hooks'

export function rowAt(count: number, top: (i: number) => number, y: number) {
  let lo = 0
  let hi = count
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (top(mid + 1) <= y) lo = mid + 1
    else hi = mid
  }
  return Math.min(lo, Math.max(0, count - 1))
}

export function useRowWindow(
  count: number, estimate: number, top: (i: number) => number,
  position: (height: number) => number,
  scroll: (y: number, height: number) => void,
) {
  const ref = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(12 * estimate)
  useLayoutEffect(() => {
    const view = ref.current!
    const measure = () => { if (view.clientHeight) setHeight(view.clientHeight) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(view)
    return () => observer.disconnect()
  }, [])

  const total = top(count)
  const y = Math.max(0, Math.min(position(height), total - height))
  const start = Math.max(0, rowAt(count, top, y) - 2)
  const end = Math.min(count, rowAt(count, top, y + height) + 3)
  // Браузер округляет scrollTop. Не превращаем свою коррекцию в ручную прокрутку.
  const applied = useRef(0)
  useLayoutEffect(() => {
    const view = ref.current!
    view.scrollTop = y
    applied.current = view.scrollTop
  }, [y, total, height])
  function onScroll() {
    const next = ref.current!.scrollTop
    if (next === applied.current) return
    applied.current = next
    scroll(next, height)
  }
  return { ref, onScroll, start, end, before: top(start), after: total - top(end), y, height }
}
