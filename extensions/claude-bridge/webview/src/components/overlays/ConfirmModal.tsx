import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { useRef } from 'preact/hooks'
import styles from './ConfirmModal.module.css'
import { useDialogFocus } from '../../lib/dialog-focus'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'

interface ConfirmModalProps {
  title: string
  text: string
  confirmLabel?: string
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmModal({ title, text, confirmLabel = 'Delete', onConfirm, onCancel }: ConfirmModalProps): JSX.Element {
  const confirmBtnRef = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  useEscapeLayer(true, escapePriority.dialog, onCancel, () => dialog.current)
  useDialogFocus(true, dialog, confirmBtnRef)

  function handleOverlayClick(e: MouseEvent): void {
    if (e.target === e.currentTarget) onCancel()
  }

  return (
    <div class={styles.overlay} onClick={handleOverlayClick}>
      <div ref={dialog} class={styles.dialog} role="dialog" aria-modal="true" aria-label={title}>
        <h3 class={styles.title}>{title}</h3>
        <p class={styles.body}>{text}</p>
        <div class={styles.actions}>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            buttonRef={confirmBtnRef}
            variant="danger"
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}
