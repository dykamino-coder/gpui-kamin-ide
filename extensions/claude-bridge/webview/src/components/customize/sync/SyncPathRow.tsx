// Copy-on-click monospace path chip. Used for the "Sync base" + "Token dir" rows.

import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { copyWithFeedback } from '../../../lib/clipboard'

export function SyncPathRow({ label, value }: { label: string; value: string | undefined }): JSX.Element {
  async function copy(): Promise<void> {
    if (value) await copyWithFeedback(value, 'Path copied')
  }
  return (
    <div style="display:flex;align-items:center;gap:8px;padding:4px 10px;background:var(--bg-sidebar);border:1px solid var(--ring-soft);border-radius:var(--radius-md);margin-bottom:6px;font-family:var(--font-mono);font-size:var(--fs-code)">
      <span style="color:var(--text-muted)">{label}:</span>
      <span style="color:var(--text-primary);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title={value}>{value}</span>
      <Button
        onClick={copy}
        disabled={!value}
        data-tooltip="Copy"
      >
        <i class="fas fa-copy" />
      </Button>
    </div>
  )
}
