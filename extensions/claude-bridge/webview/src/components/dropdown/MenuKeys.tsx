import type { ComponentChildren, JSX } from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'

interface Props {
  open: boolean
  expanded?: boolean
  /** Opens a row's submenu (its `data-menu-row` key), or closes it (null). */
  onExpand: (key: string | null) => void
  children: ComponentChildren
}

const ROW = '[data-menu-row]:not([aria-disabled="true"])'
const ITEM = '[data-menu-item]:not([aria-disabled="true"])'

function step(list: HTMLElement[], from: Element | null, delta: number): HTMLElement | undefined {
  if (!list.length) return undefined
  const index = from ? list.indexOf(from as HTMLElement) : -1
  return list[(index + delta + list.length) % list.length]
}

/** Where the focus goes back when the menu closes and nothing else took it:
 *  the element focused before the menu opened, else the chat's input. */
function returnTarget(before: Element | null): HTMLElement | null {
  if (before instanceof HTMLElement && before !== document.body && before.isConnected) return before
  const input = document.getElementById('prompt-input')
  return input instanceof HTMLElement && !(input as HTMLTextAreaElement).disabled ? input : null
}

/** Keyboard of a two-level menu: ↑/↓ (and Tab / Shift+Tab) move between rows
 *  or between a submenu's items, Home / End to the first or last, → / Enter /
 *  Space open a row's submenu and enter it, ← / Esc leave the submenu for its
 *  row (Esc on a row closes the menu, as the dropdown does), Enter / Space pick
 *  an item. Focus starts on the first row and, once the menu closes, returns
 *  where it was (the chat input), so typing goes on after a pick. */
export function MenuKeys({ open, expanded = false, onExpand, children }: Props): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEscapeLayer(open && expanded, escapePriority.submenu, () => {
    const row = ref.current?.querySelector<HTMLElement>('[data-menu-row][aria-expanded="true"]')
    if (!row) return false
    onExpand(null)
    row.focus({ preventScroll: true })
  }, () => ref.current)

  useEffect(() => {
    if (!open) return
    const before = document.activeElement
    ref.current?.querySelector<HTMLElement>(ROW)?.focus({ preventScroll: true })
    return () => {
      // Only a focus the menu held (or lost to nothing) goes back: a click
      // that focused something else keeps it.
      const active = document.activeElement
      const held = !active || active === document.body || (ref.current?.contains(active) ?? false)
      if (held) returnTarget(before)?.focus({ preventScroll: true })
    }
  }, [open])

  /** The key's target in `list` from `from`, or undefined for another key. */
  function moveKey(event: KeyboardEvent, list: HTMLElement[], from: Element | null): HTMLElement | undefined | null {
    if (event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey)) return step(list, from, 1)
    if (event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey)) return step(list, from, -1)
    if (event.key === 'Home') return list[0]
    if (event.key === 'End') return list[list.length - 1]
    return null
  }

  function enter(row: HTMLElement): void {
    onExpand(row.dataset.menuRow ?? null)
    // The submenu renders on the next frame.
    setTimeout(() => {
      const panel = row.nextElementSibling as HTMLElement | null
      panel?.querySelector<HTMLElement>(ITEM)?.focus()
    }, 0)
  }

  function onKeyDown(event: KeyboardEvent): void {
    const root = ref.current
    const active = document.activeElement as HTMLElement | null
    if (!root || !active || !root.contains(active)) return
    const row = active.matches(ROW) ? active : null
    if (row) {
      const rows = [...root.querySelectorAll<HTMLElement>(ROW)]
      const target = moveKey(event, rows, row)
      if (target !== null) {
        target?.focus()
      } else if (event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') {
        enter(row)
      } else return
      event.preventDefault()
      return
    }
    const panel = active.closest<HTMLElement>('[role="menu"]')
    const owner = panel?.previousElementSibling as HTMLElement | null
    if (!panel || !owner?.matches(ROW)) return
    const items = [...panel.querySelectorAll<HTMLElement>(ITEM)]
    const target = moveKey(event, items, active)
    if (target !== null) {
      target?.focus()
    } else if (event.key === 'Enter' || event.key === ' ') {
      active.click()
    } else if (event.key === 'ArrowLeft') {
      onExpand(null)
      owner.focus()
      event.stopPropagation()
    } else return
    event.preventDefault()
  }

  return (
    <div ref={ref} role="menu" aria-orientation="vertical" onKeyDown={onKeyDown}>
      {children}
    </div>
  )
}
