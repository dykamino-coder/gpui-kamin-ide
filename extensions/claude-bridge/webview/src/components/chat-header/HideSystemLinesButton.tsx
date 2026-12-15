import type { JSX } from 'preact'
import { useBridge } from '../../hooks/useBridge'
import { hideSystemLines, setHideSystemLines } from '../../signals/system-lines'
import styles from './HideSystemLinesButton.module.css'

export interface HideSystemLinesButtonProps {
  /** Optional overrides for isolated tests; production reads the client-wide signal. */
  hidden?: boolean
  onToggle?: () => void
}

/** Header toggle for showing system/status lines in the chat transcript. */
export function HideSystemLinesButton({ hidden, onToggle }: HideSystemLinesButtonProps = {}): JSX.Element {
  const bridge = useBridge()
  const isHidden = hidden ?? hideSystemLines.value
  const label = isHidden ? 'Show system lines' : 'Hide system lines'
  const cls = ['header-btn', styles.button, !isHidden ? styles.active : ''].filter(Boolean).join(' ')

  const handleClick = (): void => {
    if (onToggle) onToggle()
    else setHideSystemLines(!isHidden, bridge)
  }

  return (
    <button
      type="button"
      class={cls}
      data-tooltip={label}
      aria-label={label}
      aria-pressed={!isHidden}
      onClick={handleClick}
    >
      <i class="fas fa-filter" aria-hidden="true" />{label}
    </button>
  )
}
