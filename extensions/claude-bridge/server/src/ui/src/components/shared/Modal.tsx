import { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { bindDialogFocus } from '@kamin/bridge-ui/dialog-focus'
import { registerEscapeLayer, escapePriority } from '@kamin/bridge-ui/escape-router'
import button from '@kamin/bridge-ui/Button.module.css'
import styles from '@kamin/bridge-ui/Modal.module.css'

interface ModalProps {
  isOpen: boolean
  onClose: () => void
  title?: string
  children: ComponentChildren
  footer?: ComponentChildren
  size?: 'sm' | 'md' | 'lg' | 'xl'
  closeOnOverlay?: boolean
}

export function Modal({ isOpen, onClose, title, children, footer, size = 'md', closeOnOverlay = true }: ModalProps) {
  const dialog = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useLayoutEffect(() => {
    if (!isOpen) return
    const release = registerEscapeLayer(
      escapePriority.dialog,
      () => close.current(),
      () => dialog.current,
    )
    const restore = bindDialogFocus(dialog, {
      initial: () => dialog.current?.querySelector<HTMLElement>('[autofocus]') ?? null,
      lockScroll: true,
    })
    return () => {
      release()
      restore()
    }
  }, [isOpen])

  if (!isOpen) return null

  return (
    <div class={styles.overlay} onClick={closeOnOverlay ? onClose : undefined}>
      <div
        class={`${styles.modal} ${styles[size === 'lg' ? 'wide' : size]}`}
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        {title && (
          <div class={styles.header}>
            <h3 class={styles.title}>{title}</h3>
            <button
              type="button"
              class={[button.btn, button.iconButton, button.ghost].join(' ')}
              aria-label="Close"
              onClick={onClose}
            >
              <i class="fa-solid fa-xmark" />
            </button>
          </div>
        )}
        <div class={styles.body}>{children}</div>
        {footer && <div class={styles.footer}>{footer}</div>}
      </div>
    </div>
  )
}
