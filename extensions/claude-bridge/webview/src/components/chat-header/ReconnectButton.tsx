import type { JSX } from 'preact'

interface ReconnectButtonProps {
  reason?: string
  onClick: () => void
}

export function ReconnectButton({ onClick, reason }: ReconnectButtonProps): JSX.Element {
  const label = reason ? `${reason}. Reconnect now` : 'Reconnect session'
  return (
    <button class={reason ? 'header-btn retry-reason' : 'header-btn'} data-tooltip={label} aria-label={label} type="button" onClick={onClick}>
      {reason && <span>{reason}</span>}
      <i class="fas fa-rotate-right" aria-hidden="true" />
    </button>
  )
}
