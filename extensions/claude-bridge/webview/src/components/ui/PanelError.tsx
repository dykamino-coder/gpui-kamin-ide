import type { JSX } from 'preact'

/** Why a panel could not read its data, and Retry. Without it a failed load
 *  falls through to the empty state ("None found"), which wrongly reads as
 *  "nothing here". `kept`: what was read before stays on screen below, so this
 *  is one row above it. */
export function PanelError({ message, onRetry, kept = false }: { message: string; onRetry: () => void; kept?: boolean }): JSX.Element {
  return (
    <div role="alert" style={kept
      ? 'display:flex;align-items:center;gap:8px;padding:8px 12px;color:var(--text-muted)'
      : 'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:28px 20px;text-align:center;color:var(--text-muted)'}>
      <i class="fas fa-triangle-exclamation" style={`font-size:${kept ? 'var(--fs-md)' : '22px'};color:var(--accent-yellow);opacity:0.85`} />
      <div style={`font-size:var(--fs-sm);line-height:1.4;color:var(--text-primary);overflow-wrap:anywhere;${kept ? 'flex:1;min-width:0' : 'max-width:320px'}`}>Could not load: {message}</div>
      <button
        type="button"
        onClick={onRetry}
        style="display:inline-flex;align-items:center;gap:6px;padding:6px 16px;border-radius:var(--radius-sm);border:1px solid var(--divider-soft, color-mix(in srgb, var(--text-primary) 14%, transparent));background:color-mix(in srgb, var(--text-primary) 6%, transparent);color:var(--text-primary);font-size:var(--fs-sm);cursor:pointer"
      >
        <i class="fas fa-rotate" /> Retry
      </button>
    </div>
  )
}
