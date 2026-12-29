// Mounted only while open. Keyboard ownership follows the topmost dialog.
import type { ComponentChildren, JSX } from 'preact'
import { useRef } from 'preact/hooks'
import styles from '@kamin/bridge-ui/Modal.module.css'
import { useDialogFocus } from '../../lib/dialog-focus'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'
import { Button } from './Button'

interface Props {
  title: string
  children: ComponentChildren
  footer?: ComponentChildren
  size?: 'sm' | 'md' | 'lg'
  initialFocus?: { readonly current: HTMLElement | null }
  onClose?: () => void
  showClose?: boolean
}

export function Modal({ title, children, footer, size = 'md', initialFocus, onClose, showClose = true }: Props): JSX.Element {
  const dialog = useRef<HTMLDivElement>(null)
  useEscapeLayer(true, escapePriority.dialog, () => onClose?.(), () => dialog.current)
  useDialogFocus(true, dialog, initialFocus)

  return (
    <div class={styles.overlay} onClick={event => {
      event.stopPropagation()
      if (event.target === event.currentTarget) onClose?.()
    }}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-label={title}
        tabIndex={-1} class={[styles.modal, styles[size]].join(' ')}>
        <div class={styles.header}>
          <h3 class={styles.title}>{title}</h3>
          {showClose && onClose && (
            <Button size="icon" variant="ghost" aria-label="Close" data-tooltip="Close" onClick={onClose}>
              <i class="fas fa-times" />
            </Button>
          )}
        </div>
        <div class={styles.body}>{children}</div>
        {footer && <div class={styles.footer}>{footer}</div>}
      </div>
    </div>
  )
}
