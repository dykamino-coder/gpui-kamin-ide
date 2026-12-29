import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { useRef } from 'preact/hooks'
import styles from './ConfirmModal.module.css'
import { Modal } from '../ui/Modal'

interface ConfirmModalProps {
  title: string
  text: string
  confirmLabel?: string
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmModal({ title, text, confirmLabel = 'Delete', onConfirm, onCancel }: ConfirmModalProps): JSX.Element {
  const confirmBtnRef = useRef<HTMLButtonElement>(null)
  return (
    <Modal title={title} onClose={onCancel} showClose={false} size="sm" initialFocus={confirmBtnRef}
      footer={<>
        <Button onClick={onCancel}>Cancel</Button>
        <Button buttonRef={confirmBtnRef} variant="danger" onClick={onConfirm}>{confirmLabel}</Button>
      </>}>
      <p class={styles.body}>{text}</p>
    </Modal>
  )
}
