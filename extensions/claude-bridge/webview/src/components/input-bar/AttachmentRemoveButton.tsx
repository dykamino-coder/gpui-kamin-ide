import { Button } from '../ui/Button'
import type { JSX } from 'preact'

interface AttachmentRemoveButtonProps {
  onClick: () => void
}

export function AttachmentRemoveButton({ onClick }: AttachmentRemoveButtonProps): JSX.Element {
  return (
    <Button size="icon" variant="danger" class="attachment-remove" title="Remove" aria-label="Remove" onClick={onClick}>
      &times;
    </Button>
  )
}
