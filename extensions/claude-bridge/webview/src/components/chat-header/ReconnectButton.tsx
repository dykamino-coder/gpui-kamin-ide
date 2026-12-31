import { Button } from '../ui/Button'
import type { JSX } from 'preact'

interface ReconnectButtonProps {
  reason?: string
  onClick: () => void
}

export function ReconnectButton({ onClick, reason }: ReconnectButtonProps): JSX.Element {
  const label = reason ? `${reason}. Reconnect now` : 'Reconnect session'
  return (
    <Button class={reason ? 'retry-reason' : undefined} headerLabel={label} onClick={onClick}>
      {reason && <span>{reason}</span>}
      <i class="fas fa-rotate-right" aria-hidden="true" />
    </Button>
  )
}
