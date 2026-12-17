import { useState } from 'preact/hooks'
import type { JSX } from 'preact'
import { formatBytes, utf8Bytes } from '@kamin/bridge-contracts/workspace-draft'

/** Characters a user message row draws until asked for the rest. A pasted
 *  4.8 MB message drawn whole blocked the page for about a second at every
 *  render; long tool output is folded the same way (BashToolRender). */
export const USER_TEXT_PREVIEW_CHARS = 16_000

/** The text of a user message, bounded: the start of a long one, and a button
 *  that draws all of it. Copy / Save (MessageActions) always take the whole. */
export function BoundedUserText({ text }: { text: string }): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  if (text.length <= USER_TEXT_PREVIEW_CHARS) return <div class="entry-text">{text}</div>
  const shown = expanded ? text : text.slice(0, USER_TEXT_PREVIEW_CHARS)
  return (
    <div>
      <div class="entry-text">{shown}{expanded ? '' : '…'}</div>
      <div style="display:flex;gap:6px;margin-top:4px;align-items:center">
        {!expanded && (
          <span style="font-size:var(--fs-xs);color:var(--text-muted);font-style:italic">
            Showing the first {Math.round(USER_TEXT_PREVIEW_CHARS / 1000)}K characters of {formatBytes(utf8Bytes(text))}.
          </span>
        )}
        <span style="flex:1" />
        <button
          class="user-text-toggle"
          onClick={() => setExpanded(!expanded)}
          type="button"
          style="background:transparent;border:1px solid var(--bg-overlay);color:var(--text-secondary);padding:4px 10px;border-radius:var(--radius-xs);cursor:pointer;font-size:var(--fs-xs)"
        >
          {expanded ? 'Collapse' : 'Show all'}
        </button>
      </div>
    </div>
  )
}
