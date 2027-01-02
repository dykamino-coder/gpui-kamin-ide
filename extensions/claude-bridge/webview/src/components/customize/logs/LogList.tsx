//! Высоты строк зависят от ширины и раскрытия. Якорь хранит смещение внутри
//! записи, пока она есть в буфере. Пустой якорь означает слежение за концом.
import { memo } from 'preact/compat'
import { useCallback, useId, useLayoutEffect, useReducer, useRef } from 'preact/hooks'
import { Button } from '../../ui/Button'
import { logClock } from '../../../lib/log-clock'
import { rowAt, useRowWindow } from '../useRowWindow'
import { estimate, type LogBuffer, type LogItem } from './log-buffer'
import styles from './LogsPanel.module.css'

interface Props {
  // Буфер меняется на месте, сигналом для Preact служит номер публикации.
  revision: number
  buffer: LogBuffer
  loadError: string
}

export function LogList({ buffer, loadError }: Props) {
  const [, redraw] = useReducer((n: number, _: void) => n + 1, 0)
  const anchor = useRef<{ id: number, delta: number } | null>(null)
  const focus = useRef<number | null>(null)
  const [layout, remeasure] = useReducer((n: number, _: void) => n + 1, 0)
  const content = useRef<HTMLDivElement>(null)
  const count = buffer.length
  const top = buffer.top
  function position() {
    if (!anchor.current || !count) return top(count)
    const i = buffer.indexOf(anchor.current.id)
    return i < 0 ? 0 : top(i) + Math.min(anchor.current.delta, buffer.at(i).height - 1)
  }
  function scroll(y: number, height: number) {
    const i = rowAt(count, top, y)
    anchor.current = !count || top(count) - height - y < 2
      ? null : { id: buffer.at(i).id, delta: y - top(i) }
    redraw()
  }
  const view = useRowWindow(count, estimate, top, position, scroll)
  const { start, end } = view
  const toggle = useCallback((item: LogItem) => {
    item.expanded = !item.expanded
    remeasure()
  }, [])

  useLayoutEffect(() => {
    const el = content.current!
    if (focus.current !== null) {
      el.querySelector<HTMLButtonElement>(`[data-log-id="${focus.current}"] button`)?.focus({ preventScroll: true })
      focus.current = null
    }
  })
  useLayoutEffect(() => {
    if (!count) {
      anchor.current = null
      return
    }
    const el = content.current!
    const heights = Array.from(el.children, row => row.getBoundingClientRect().height)
    if (buffer.measure(start, heights)) redraw()
  }, [buffer.at(start), buffer.at(end - 1), layout])
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => remeasure())
    observer.observe(content.current!)
    return () => observer.disconnect()
  }, [])

  // Между двумя записями с подробностями могут быть сотни простых строк.
  function navigate(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || !count) return
    const target = event.target as HTMLElement
    const row = target.closest<HTMLElement>('[data-log-id]')
    if (target.tagName === 'PRE' && event.key !== 'Tab') return
    const current = row ? buffer.indexOf(Number(row.dataset.logId)) : -1
    const back = event.key === 'ArrowUp' || event.key === 'End' || (event.key === 'Tab' && event.shiftKey)
    const step = back ? -1 : 1
    let i = current + step
    if (current < 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      i = rowAt(count, top, view.y + (back ? view.height - 1 : 0))
    } else if (event.key === 'Home') i = 0
    else if (event.key === 'End') i = count - 1
    else if (event.key === 'Tab') {
      if (current < 0 || (back && target.tagName === 'PRE')
        || (!back && target.tagName === 'BUTTON' && buffer.at(current).expanded)) return
    } else if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    while (i >= 0 && i < count && !buffer.at(i).entry.stack) i += step
    if (i < 0 || i >= count) return
    if (event.key === 'Tab' && i >= start && i < end) return
    event.preventDefault()
    focus.current = buffer.at(i).id
    scroll(Math.min(top(i), Math.max(view.y, top(i) + estimate - view.height)), view.height)
  }

  const rows = []
  for (let i = start; i < end; i++) {
    const item = buffer.at(i)
    rows.push(<LogRow key={item.id} item={item} expanded={item.expanded} toggle={toggle} />)
  }
  return (
    <div class={styles.list} ref={view.ref} onScroll={view.onScroll} tabIndex={0}
      role="region" aria-label="Log entries" onKeyDown={navigate}>
      <div style={{ height: view.before }} />
      <div ref={content}>
        {count ? rows : <div class={styles.empty}>
          {buffer.size ? 'No entries match the current filter.' : !loadError && 'No events captured yet.'}
        </div>}
      </div>
      <div style={{ height: view.after }} />
    </div>
  )
}

interface RowProps {
  item: LogItem
  expanded: boolean
  toggle: (item: LogItem) => void
}

const LogRow = memo(function LogRow({ item, expanded, toggle }: RowProps) {
  const { entry } = item
  const id = useId()
  const color = entry.level === 'error' ? 'var(--accent-red)' : entry.level === 'warn' ? 'var(--accent-yellow)' : 'var(--text-secondary)'
  const summary = <>
    <span class={styles.time}>{logClock(entry.ts)}</span>
    <span class={styles.level} style={{ color }}>{entry.level}</span>
    <span class={styles.source}>{entry.source}</span>
    <span class={styles.msg}>{entry.message}</span>
    {entry.stack && <i aria-hidden="true" class={`fas fa-chevron-${expanded ? 'down' : 'right'} ${styles.arrow}`} />}
  </>
  return (
    <div data-log-id={item.id} class={expanded ? styles.rowExpanded : undefined}>
      {entry.stack ? (
        <Button size="bare" class={styles.row} aria-expanded={expanded}
          aria-controls={expanded ? id : undefined} onClick={() => toggle(item)}>{summary}</Button>
      ) : <div class={styles.row}>{summary}</div>}
      {expanded && <pre id={id} tabIndex={0} class={styles.stack}>{entry.stack}</pre>}
    </div>
  )
})
