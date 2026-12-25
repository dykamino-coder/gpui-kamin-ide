import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import type { JsonlEntryData } from '../../types/jsonl'
import { JsonlTimestamp } from './JsonlTimestamp'
import { renderMarkdown } from '../../utils/render-markdown'
import { compactSummaryText } from '@kamin/bridge-client/chat-view'

export function CompactSummaryEntry({ entry }: { entry: JsonlEntryData }): JSX.Element | null {
  const [expanded, setExpanded] = useState(false)
  // Shared with JsonlEntry (entry-draws.ts) so an empty summary is never mounted.
  const text = compactSummaryText(entry)
  if (!text) return null
  const wordCount = text.split(/\s+/).length
  const preview = text.slice(0, 180)

  return (
    <div class="jsonl-entry jsonl-entry-system">
      <div class="entry-role">
        <i class="fas fa-file-lines" style="font-size:10px;color:var(--text-secondary)" />
        {' '}
        <span style="color:var(--text-secondary);font-weight:600">Pre-compact summary</span>
        {' '}
        <span style="color:var(--text-disabled);font-size:var(--fs-xs);margin-left:6px">{wordCount.toLocaleString('en-US')} words</span>
        {' '}
        {entry.timestamp && <JsonlTimestamp timestamp={entry.timestamp} />}
      </div>
      <div style="padding:8px 12px;background:var(--bg-primary);border:1px solid var(--bg-surface);border-radius:var(--radius-sm);margin-top:4px;color:var(--text-primary);font-size:var(--fs-sm)">
        {expanded ? (
          <div dangerouslySetInnerHTML={{ __html: renderMarkdown(text, { workspaceLinks: true }) }} />
        ) : (
          <>
            <div style="color:var(--text-secondary);line-height:1.55;white-space:pre-wrap">{preview}{text.length > preview.length ? '…' : ''}</div>
          </>
        )}
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          style="margin-top:8px;background:var(--bg-surface);color:var(--text-secondary);border:1px solid var(--bg-overlay);padding:4px 12px;border-radius:var(--radius-xs);font-size:var(--fs-sm);cursor:pointer"
        >
          {expanded ? 'Collapse' : 'Show full summary'}
        </button>
      </div>
    </div>
  )
}
