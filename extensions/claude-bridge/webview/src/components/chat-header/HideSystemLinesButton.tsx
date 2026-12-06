import type { JSX } from 'preact'
import { useBridge } from '../../hooks/useBridge'
import { activeSystemLineCount, hideSystemLines, setHideSystemLines } from '../../signals/system-lines'
import styles from './HideSystemLinesButton.module.css'

export interface HideSystemLinesButtonProps {
  /** Optional overrides for isolated tests; production reads client-wide signals. */
  hidden?: boolean
  hiddenCount?: number
  onToggle?: () => void
}

/** Header toggle for hiding system/status lines in the chat transcript. */
export function HideSystemLinesButton({ hidden, hiddenCount, onToggle }: HideSystemLinesButtonProps = {}): JSX.Element {
  const bridge = useBridge()
  const isHidden = hidden ?? hideSystemLines.value
  const count = hiddenCount ?? activeSystemLineCount.value
  const showCount = isHidden && count > 0
  const label = isHidden ? `System lines hidden (${count}) — show all` : 'Showing all lines — hide system lines'
  const cls = ['header-btn', styles.button, isHidden ? styles.active : '', showCount ? styles.withCount : '']
    .filter(Boolean)
    .join(' ')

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
      aria-pressed={isHidden}
      onClick={handleClick}
    >
      <i class={isHidden ? 'fas fa-filter' : 'fas fa-list'} aria-hidden="true" />
      {showCount && <span class={styles.count}>{count}</span>}
    </button>
  )
}
