import type { JSX, RefObject } from 'preact'
import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import styles from './Dropdown.module.css'
import { DropdownMenu } from './DropdownMenu'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'
import { keepChatWriter, menuReturn } from '../../lib/chat-focus'

interface DropdownProps {
  trigger: ComponentChildren
  open: boolean
  onToggle: () => void
  children: ComponentChildren
  align?: 'left' | 'right'
  placement?: 'above' | 'auto'
}

// Module-level coordinator: only one dropdown stays open at a time.
// Tracks the *instance* (stable id) so closing doesn't rely on function
// identity — onToggle is recreated every render, which otherwise leaves a
// stale closer pointing at a closed dropdown and accidentally reopens it on
// the next switch.
interface OpenEntry { id: number; close: () => void }
let currentEntry: OpenEntry | null = null
let nextDropdownId = 0

export function Dropdown({ trigger, open, onToggle, children, align = 'left', placement = 'above' }: DropdownProps): JSX.Element {
  const triggerRef = useRef<HTMLDivElement>(null)
  const restore = useRef<ReturnType<typeof menuReturn> | null>(null)
  const onToggleRef = useRef(onToggle)
  onToggleRef.current = onToggle
  const idRef = useRef<number>(-1)
  if (idRef.current === -1) idRef.current = ++nextDropdownId
  useEscapeLayer(open, escapePriority.menu, () => {
    onToggleRef.current()
    // In the composer MenuKeys already owns the return, including a keyboard opener.
    if (!triggerRef.current?.closest('.input-bar'))
      triggerRef.current?.querySelector<HTMLElement>('button, [tabindex]')?.focus({ preventScroll: true })
  }, () => triggerRef.current)

  // An outside press can follow a reopen before the next paint.
  useLayoutEffect(() => {
    if (!open) {
      if (currentEntry?.id === idRef.current) currentEntry = null
      return
    }
    // Close any other dropdown that was open before us.
    if (currentEntry && currentEntry.id !== idRef.current) {
      const prev = currentEntry
      currentEntry = null  // clear before calling so the closer's cleanup is a no-op
      prev.close()
    }
    currentEntry = { id: idRef.current, close: () => onToggleRef.current() }

    function handleOutside(e: MouseEvent): void {
      const target = e.target as Node | null
      if (!target) return
      if (triggerRef.current && !triggerRef.current.contains(target)) {
        restore.current?.(true)
        onToggleRef.current()
      }
    }
    // We live in a sandboxed iframe: a `mousedown` in the HOST document (clicking
    // outside this iframe) never reaches us, so the dropdown would stay open. The
    // iframe window losing focus IS observable — close on it so an outside click
    // in the main app dismisses the menu too.
    function handleBlur(): void { onToggleRef.current() }
    // Capture phase so stopPropagation() on another trigger doesn't block us.
    document.addEventListener('mousedown', handleOutside, true)
    window.addEventListener('blur', handleBlur)
    return () => {
      restore.current = null
      document.removeEventListener('mousedown', handleOutside, true)
      window.removeEventListener('blur', handleBlur)
      if (currentEntry?.id === idRef.current) currentEntry = null
    }
  }, [open])

  return (
    <div class={`perm-dropdown ${styles.dropdown}`} ref={triggerRef}>
      <div onMouseDown={e => { if (e.currentTarget.closest('.input-bar')) keepChatWriter(e) }}
        onClick={e => {
          e.stopPropagation()
          if (!open && e.currentTarget.closest('.input-bar')) restore.current = menuReturn()
          onToggle()
        }}>
        {trigger}
      </div>
      <DropdownMenu anchorRef={triggerRef as RefObject<HTMLElement>} open={open} align={align} placement={placement}>
        {open && children}
      </DropdownMenu>
    </div>
  )
}
