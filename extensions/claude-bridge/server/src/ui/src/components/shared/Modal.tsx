import { ComponentChildren } from 'preact'
import { useEffect } from 'preact/hooks'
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
  useEffect(() => {
    if (!isOpen) return
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleEscape)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', handleEscape)
      document.body.style.overflow = ''
    }
  }, [isOpen, onClose])

  if (!isOpen) return null

  return (
    <div class={styles.overlay} onClick={closeOnOverlay ? onClose : undefined}>
      <div
        class={`${styles.modal} ${styles[size === 'lg' ? 'wide' : size]}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        {title && (
          <div class={styles.header}>
            <h3 class={styles.title}>{title}</h3>
            <button type="button" class={[button.btn, button.iconButton, button.ghost].join(" ")} aria-label="Close" onClick={onClose}>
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
