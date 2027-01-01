import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { showToast } from '../../../signals/toasts'
import { useTemporaryStatus } from '../shared/useTemporaryStatus'
import { writeClipboardText } from '../../../lib/clipboard'
import { formatHookDeclaration, type ApprovalHandler } from './hook-approval-display'
import { errorText } from '../../../lib/own-errors'

interface Props { disabled: boolean; pluginId: string; handler: ApprovalHandler }

export function CopyDeclaration({ disabled, pluginId, handler }: Props): JSX.Element {
  const [label, confirm] = useTemporaryStatus(1800)
  async function copy(): Promise<void> {
    try {
      await writeClipboardText(formatHookDeclaration(handler))
      confirm('Copied')
    } catch (err) {
      confirm('')
      showToast({ type: 'error', title: pluginId, message: errorText(err) })
    }
  }
  return (
    <Button size="compact"
      onClick={() => void copy()}
      disabled={disabled}
      style="position:absolute;top:6px;right:6px"
    >
      <span role="status">{label || 'Copy'}</span>
    </Button>
  )
}
