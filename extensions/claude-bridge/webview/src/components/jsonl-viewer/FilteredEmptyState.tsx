import type { JSX } from 'preact'
import styles from './JsonlViewer.module.css'

export interface FilteredEmptyStateProps {
  hiddenCount: number
  onShow: () => void
}

/** Empty-chat state when rows exist or were all filtered out by hide-system-lines. */
export function FilteredEmptyState({ hiddenCount, onShow }: FilteredEmptyStateProps): JSX.Element {
  if (hiddenCount > 0) {
    const label = `${hiddenCount} ${hiddenCount === 1 ? 'system line' : 'system lines'} hidden`
    return (
      <div class={styles.empty} role="status">
        <div style="display:inline-flex;align-items:center;gap:8px;color:var(--text-muted);font-size:var(--fs-xs)">
          <i class="fas fa-filter" style="font-size:11px;color:var(--text-disabled)" aria-hidden="true" />
          <span>{label}</span>
          <button
            type="button"
            onClick={onShow}
            style="background:transparent;border:1px solid var(--bg-overlay);border-radius:var(--radius-sm);color:var(--accent-primary);padding:2px 8px;font-size:var(--fs-sm);font-weight:500;cursor:pointer"
          >
            Show
          </button>
        </div>
      </div>
    )
  }

  return (
    <div class={styles.empty}>
      <i class="fas fa-comments" style="font-size:32px;color:var(--text-disabled)" />
      <span style="color:var(--text-muted);font-size: var(--fs-md);font-weight:500">Session Log</span>
      <span style="color:var(--text-disabled);font-size:var(--fs-xs);text-align:center;max-width:240px;line-height:1.5">
        Messages and tool calls will appear here as the conversation flows
      </span>
    </div>
  )
}
