//! Полная позиция выбора и видимый диапазон палитры. Прокрутка колесом
//! переносит выбор к ближайшему видимому краю, стрелки двигают сам список.
import { useLayoutEffect, useReducer, useRef, useState } from 'preact/hooks'
import type { WorkspaceCommand } from './CommandPalette'

export const rowHeight = 34
const margin = 2

export function useCommandWindow(rows: WorkspaceCommand[]) {
  const list = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(12 * rowHeight)
  const cursor = useRef<{ id?: string, index: number }>({ index: 0 })
  const [, redraw] = useReducer((n: number, _: void) => n + 1, 0)
  const count = rows.length
  const { id, index } = cursor.current
  const found = id === undefined || rows[index]?.id === id ? index : rows.findIndex(row => row.id === id)
  const active = found >= 0 ? found : Math.min(index, Math.max(0, count - 1))

  function select(next: number) {
    if (next === active) return
    cursor.current = { id: rows[next]?.id, index: next }
    redraw()
  }
  function reset() {
    cursor.current = { index: 0 }
    redraw()
  }
  // После удаления запоминаем соседа, даже если прежний id позже вернётся.
  useLayoutEffect(() => {
    cursor.current = { id: rows[active]?.id, index: active }
  })

  useLayoutEffect(() => {
    const view = list.current!
    const measure = () => setHeight(view.clientHeight || 12 * rowHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(view)
    return () => observer.disconnect()
  }, [])

  // Следующая стрелка может прийти раньше события scroll от предыдущей.
  const offset = useRef(0)
  const top = Math.max(0, Math.min(offset.current, count * rowHeight - height))
  const reveal = Math.min(active * rowHeight, Math.max(top, (active + 1) * rowHeight - height))
  const start = Math.max(0, Math.floor(reveal / rowHeight) - margin)
  const end = Math.min(count, Math.ceil((reveal + height) / rowHeight) + margin)

  useLayoutEffect(() => {
    const view = list.current!
    if (view.scrollTop !== reveal) view.scrollTop = reveal
    offset.current = reveal
  }, [reveal])

  function scroll() {
    const view = list.current!
    const y = view.scrollTop
    if (y === offset.current) return
    offset.current = y
    const first = Math.ceil(y / rowHeight)
    const last = Math.floor((y + height) / rowHeight) - 1
    const next = Math.max(0, Math.min(count - 1, Math.max(first, Math.min(active, last))))
    if (next !== active) select(next)
    else redraw()
  }

  return { list, active, select, reset, scroll, start, end }
}
