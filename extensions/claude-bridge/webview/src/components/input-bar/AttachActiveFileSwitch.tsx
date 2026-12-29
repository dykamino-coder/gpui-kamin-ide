// Optional active-file context for the next message.
import { Switch } from '../ui/Switch'
import type { JSX } from 'preact'
import { useBridge } from '../../hooks/useBridge'
import { activeSelection, attachActiveFile, setAttachActiveFile } from '../../signals/file-viewer'

/** Switch placed in the InputControls row (after the
 *  permissions / bypass dropdown) that toggles whether outgoing
 *  messages auto-attach the active file path + selected lines. State
 *  is kept by the host via setAttachActiveFile. Disabled when
 *  no file is open. */
export function AttachActiveFileSwitch(): JSX.Element {
  const bridge = useBridge()
  const on = attachActiveFile.value
  const sel = activeSelection.value
  const hasFile = !!sel
  const tooltip = !hasFile
    ? 'Open a file to enable file context attach'
    : on
      ? `Auto-attach: ${sel.path}${
          sel.startLine === sel.endLine ? ` L${sel.startLine}` : ` L${sel.startLine}-L${sel.endLine}`
        }`
      : `Click to auto-attach the active file + selection on every send`

  return (
    <Switch
      inline
      label="attach file"
      tooltip={tooltip}
      checked={on}
      disabled={!hasFile && !on}
      onChange={next => setAttachActiveFile(next, bridge)}
    />
  )
}
