import type { JSX } from 'preact'
import { activeSelection, attachActiveFile } from '../../signals/file-viewer'
import { AttachActiveFileSwitch } from './AttachActiveFileSwitch'
import { describeSelection } from './file-selection'

function basename(p: string): string {
  return p.replace(/^.*[/\\]/, '')
}

/** Tiny status strip rendered above the InputBar showing the active
 *  file + caret/selection range. Visually de-emphasised so it doesn't
 *  steal attention from the textarea. Tints accent when the auto-attach
 *  switch is on so the user can see at a glance what would ride along
 *  with the next message. */
export function ActiveFileStatusBar(): JSX.Element | null {
  const sel = activeSelection.value
  if (!sel) return null
  const { label, lines, chars, truncated } = describeSelection(sel)
  const counts = `${lines} ${lines === 1 ? 'line' : 'lines'} · ${chars} chars${truncated ? ' · truncated' : ''}`
  const willAttach = attachActiveFile.value

  return (
    <div
      data-tooltip={sel.ranges ? `${sel.path} · ${label} · ${counts}` : sel.path}
      style={`
        container: file-status / inline-size;
        display:flex;align-items:center;gap:6px;
        padding:2px 10px;
        max-width:800px;width:100%;margin:0 auto;
        font-size:var(--fs-xs);color:${willAttach ? 'var(--accent-primary)' : 'var(--text-muted)'};
        font-family:var(--font-mono);
        white-space:nowrap;overflow:hidden;
        opacity:${willAttach ? 1 : 0.7};
        transition:color var(--transition-fast), opacity var(--transition-fast);
      `}
    >
      <i class={willAttach ? 'fas fa-paperclip' : 'fas fa-file-lines'} style="font-size:12px;flex-shrink:0" />
      <span style="overflow:hidden;text-overflow:ellipsis;min-width:0">{basename(sel.path)}</span>
      <span class={sel.ranges && chars ? 'file-selection-span' : undefined} style="flex-shrink:0">
        <span style="color:var(--text-disabled)">·</span> {label}
      </span>
      {sel.ranges && chars > 0 ? (
        <span class="file-selection-many">
          <span>· {counts}</span>
          <span>· {lines}L · {chars}ch{truncated ? ' (cut)' : ''}</span>
        </span>
      ) : !sel.ranges && sel.text && (
        <span class="file-selection-count">
          <span style="color:var(--text-disabled)">·</span> {counts}
        </span>
      )}
      <span style="margin-left:auto;flex-shrink:0;display:flex;align-items:center">
        <AttachActiveFileSwitch />
      </span>
    </div>
  )
}
