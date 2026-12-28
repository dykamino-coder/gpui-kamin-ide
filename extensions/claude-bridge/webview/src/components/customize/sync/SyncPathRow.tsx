// Copy-on-click monospace path chip. Used for the "Sync base" + "Token dir" rows.

import type { JSX } from 'preact'
import { copyWithFeedback } from '../../../lib/clipboard'

export function SyncPathRow({ label, value }: { label: string; value: string }): JSX.Element {
  async function copy(): Promise<void> {
    await copyWithFeedback(value, 'Path copied')
  }
  return (
    <div style="display:flex;align-items:center;gap:8px;padding:4px 10px;background:var(--bg-sidebar);border:1px solid var(--ring-soft);border-radius:var(--radius-md);margin-bottom:6px;font-family:var(--font-mono);font-size:var(--fs-code)">
      <span style="color:var(--text-muted)">{label}:</span>
      <span style="color:var(--text-primary);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title={value}>{value}</span>
      <button
        type="button"
        onClick={copy}
        data-tooltip="Copy"
        style="height:30px;padding:0 13px;border:0;border-radius:9px;font-size:13px;font-weight:500;cursor:pointer;background:var(--bg-surface);color:var(--text-primary)"
      >
        <i class="fas fa-copy" />
      </button>
    </div>
  )
}
