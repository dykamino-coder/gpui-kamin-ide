import type { JSX } from 'preact'
import { showToast } from '../../../signals/toasts'
import { useTemporaryStatus } from '../shared/useTemporaryStatus'
import { writeClipboardText } from '../../../lib/clipboard'
import { formatHookDeclaration, type ApprovalHandler } from './hook-approval-display'

interface Props { disabled: boolean; pluginId: string; handler: ApprovalHandler }

export function CopyDeclaration({ disabled, pluginId, handler }: Props): JSX.Element {
  const [label, confirm] = useTemporaryStatus(1800)
  async function copy(): Promise<void> {
    try {
      await writeClipboardText(formatHookDeclaration(handler))
      confirm('Copied')
    } catch (err) {
      confirm('')
      showToast({ type: 'error', title: pluginId, message: err instanceof Error ? err.message : String(err) })
    }
  }
  return (
    <button
      type="button"
      onClick={() => void copy()}
      disabled={disabled}
      style="position:absolute;top:6px;right:6px;padding:2px 8px;background:var(--bg-surface);border:none;color:var(--text-secondary);border-radius:var(--radius-sm);cursor:pointer;font-size:var(--fs-xxs)"
    >
      <span role="status">{label || 'Copy'}</span>
    </button>
  )
}
