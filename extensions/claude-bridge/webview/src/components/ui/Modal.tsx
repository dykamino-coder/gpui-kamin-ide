//! Верхнее окно владеет клавиатурой. Явная отмена остаётся действием самой формы.
import type { ComponentChildren, JSX, RefObject } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import styles from '@kamin/bridge-ui/Modal.module.css'
import { useDialogFocus } from '../../lib/dialog-focus'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'
import { Button } from './Button'

interface Props {
  children: ComponentChildren
  initialFocus?: { readonly current: HTMLElement | null }
  onClose?: () => void
  dirty?: boolean
  busy?: boolean
  nativeEscape?: boolean
}

interface Standard {
  title: string
  footer?: ComponentChildren
  size?: 'sm' | 'md' | 'lg' | 'editor'
  showClose?: boolean
}

// Вопросы программы измеряют собственную разметку заголовка, списка и действий.
interface Question {
  labelledBy: string
  describedBy?: string
  dialogRef: RefObject<HTMLDivElement | null>
  picking?: boolean
}

function blockPalette(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'p') {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
}

export function Modal(props: Props & (Standard | Question)): JSX.Element {
  const { children, initialFocus, onClose, dirty, busy } = props
  const local = useRef<HTMLDivElement>(null)
  const dialog = 'dialogRef' in props ? props.dialogRef : local
  const [discard, setDiscard] = useState<'ask' | 'confirmed' | null>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const dismiss = () => {
    if (busy) return
    if (dirty) setDiscard('ask')
    else onClose?.()
  }
  useEscapeLayer(!props.nativeEscape, escapePriority.dialog, dismiss, () => dialog.current)
  useDialogFocus(true, dialog, initialFocus)
  useLayoutEffect(() => {
    // При блокировке полей браузер может сбросить фокус на body.
    if (busy && document.activeElement === document.body) dialog.current?.focus()
    if (!dirty || busy) setDiscard(null)
  }, [busy, dirty])
  useLayoutEffect(() => {
    const guard = (event: KeyboardEvent) => blockPalette(event)
    window.addEventListener('keydown', guard, true)
    return () => window.removeEventListener('keydown', guard, true)
  }, [])
  // Сначала вернуть фокус форме, затем её инициатору. Оба окна могут уйти за один клик.
  useLayoutEffect(() => {
    if (discard === 'confirmed') {
      setDiscard(null)
      onClose?.()
    }
  }, [discard])

  const size = 'title' in props ? props.size ?? 'md' : props.picking ? 'picker' : 'question'
  return <>
    <div class={styles.overlay} onClick={event => {
      event.stopPropagation()
      if (event.target === event.currentTarget) dismiss()
    }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-busy={busy || undefined}
        {...('title' in props ? { 'aria-label': props.title }
          : { 'aria-labelledby': props.labelledBy, 'aria-describedby': props.describedBy })}
        tabIndex={-1} class={[styles.modal, styles[size]].join(' ')}>
        {'title' in props ? <>
          <div class={styles.header}>
            <h3 class={styles.title}>{props.title}</h3>
            {props.showClose !== false && onClose && (
              <Button size="icon" variant="ghost" aria-label="Close" data-tooltip="Close" disabled={busy} onClick={dismiss}>
                <i class="fas fa-times" />
              </Button>
            )}
          </div>
          <div class={styles.body} inert={busy}>{children}</div>
          {props.footer && <div class={styles.footer}>{props.footer}</div>}
        </> : children}
      </div>
    </div>
    {discard === 'ask' && dirty && !busy && (
      <Modal title="Discard changes?" size="sm" showClose={false} initialFocus={keep}
        onClose={() => setDiscard(null)} footer={<>
          <Button buttonRef={keep} onClick={() => setDiscard(null)}>Keep editing</Button>
          <Button variant="danger" onClick={() => setDiscard('confirmed')}>Discard</Button>
        </>}>
        Your changes haven’t been saved.
      </Modal>
    )}
  </>
}
