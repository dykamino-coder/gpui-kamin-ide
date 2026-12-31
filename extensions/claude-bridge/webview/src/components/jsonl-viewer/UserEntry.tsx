import './user-message.css'
import { queueLabels } from './queue-labels'
import { splitUploads, UploadImage } from './UploadImage'
import { SubmissionBadge } from './SubmissionBadge'
import type { JSX } from 'preact'
import type { JsonlEntryData, ContentBlock } from '../../types/jsonl'
import { hasCliXmlTags } from './cli-xml'
import { CliXmlContent } from './CliXmlContent'
import { JsonlTimestamp } from './JsonlTimestamp'
import { MessageActions } from './MessageActions'
import { GoalResultBlock, parseGoalResult } from './GoalResultBlock'
import { ToolResultBlock } from './ToolResultBlock'
import { BoundedUserText } from './BoundedUserText'
import { activeTabId } from '../../signals/tabs'

interface EditorContext {
  openedFile?: string
  selectedRange?: { line?: number; startLine?: number; endLine?: number }
  selectionLabel?: string
  selectedChars?: number
  truncated?: boolean
  textInSelectedRange?: string | null
}

/** The InputBar appends a fenced ```json editor-context\n{...}\n``` block
 *  at the end of every message when the auto-attach switch is on (see
 *  useTabSend.ts). Strip it from the visible body and surface it as a
 *  compact chip in the header — the raw JSON in the bubble is noise to
 *  the user; the model still sees it because we only post-process the
 *  display, not the JSONL payload. */
const EDITOR_CTX_RE = /\n*```json editor-context\n([\s\S]*?)\n```\s*$/
function splitEditorContext(text: string): { body: string; ctx: EditorContext | null } {
  const m = EDITOR_CTX_RE.exec(text)
  if (!m) return { body: text, ctx: null }
  try {
    const ctx = JSON.parse(m[1]!) as EditorContext
    return { body: text.slice(0, m.index).replace(/\n+$/, ''), ctx }
  } catch {
    return { body: text, ctx: null }
  }
}

function basename(p: string): string { return p.replace(/^.*[/\\]/, '') }
function rangeLabel(r: EditorContext['selectedRange']): string {
  if (!r) return ''
  if (typeof r.line === 'number') return `L${r.line}`
  if (typeof r.startLine === 'number' && typeof r.endLine === 'number') {
    return r.startLine === r.endLine ? `L${r.startLine}` : `L${r.startLine}-L${r.endLine}`
  }
  return ''
}

export function UserEntry({ entry }: { entry: JsonlEntryData }): JSX.Element | null {
  const content = entry.message?.content
  let rawText = ''
  let mediaBlocks: ContentBlock[] = []

  if (typeof content === 'string') {
    rawText = content
  } else if (Array.isArray(content)) {
    const textParts = content
      .filter((b: ContentBlock) => b.type === 'text')
      .map((b: ContentBlock) => b.text || '')
    mediaBlocks = content.filter((b: ContentBlock) => b.type === 'image' || b.type === 'attachment')
    rawText = textParts.join('\n') || (mediaBlocks.length ? '' : JSON.stringify(content))
  } else {
    rawText = JSON.stringify(content)
  }

  // `interruptedByUser` is synthesised by the merge pass in JsonlViewer:
  // CLI emits `[Request interrupted by user]` as its OWN user entry
  // (utils/messages.ts:550 createInterruptedMessage) — visually that reads
  // as a duplicate user bubble. We collapse it into a compact badge on the
  // preceding user message, matching what CLI's <InterruptedByUser /> does
  // inline (components/InterruptedByUser.tsx) minus the ANSI styling.
  const interrupted = entry.interruptedByUser === true
  const skipped = entry.skippedByUser === true

  const uploads = splitUploads(rawText, entry.attachmentKinds)
  const { body: displayText, ctx: editorCtx } = splitEditorContext(uploads.text)
  const ctxFile = editorCtx?.openedFile
  const ctxRange = typeof editorCtx?.selectionLabel === 'string' ? editorCtx.selectionLabel : rangeLabel(editorCtx?.selectedRange)
  const chars = typeof editorCtx?.selectedChars === 'number' ? editorCtx.selectedChars : editorCtx?.textInSelectedRange?.length

  // The result of a goal check (`/goal`, Stop hook) is one line of JSON that would
  // fill half of the screen. It is drawn as a card.
  const goal = parseGoalResult(displayText)
  if (goal) {
    return (
      <div class="jsonl-entry jsonl-entry-user">
        {entry.timestamp && <div class="entry-role"><JsonlTimestamp timestamp={entry.timestamp} /></div>}
        <GoalResultBlock result={goal} />
      </div>
    )
  }

  // One meta line on top (time, copy/save shown on hover or focus in their kept
  // place, badges), then the text; nothing under it. Delivery state and queue
  // controls sit under the bubble only while the message waits.
  return (
    <div class="jsonl-entry jsonl-entry-user user-message">
      <div class="user-bubble">
      <div class="user-message-meta">
        {entry.timestamp && <JsonlTimestamp timestamp={entry.timestamp} />}
        {entry.sentAsFile && <span><i class="far fa-file-lines" aria-hidden="true" /> {queueLabels().asFile}</span>}
        <MessageActions text={displayText || rawText} defaultName={`user-${entry.timestamp ?? Date.now()}.md`} />
        {ctxFile && (
          <span
            class="user-editor-context-badge"
            data-tooltip={`Sent with editor context: ${ctxFile}${ctxRange ? ` ${ctxRange}` : ''}${chars ? ` · ${chars} chars selected` : ''}${editorCtx?.truncated ? ' · truncated' : ''}`}
            style="margin-left:4px;display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:7px;background:var(--bg-surface);color:var(--accent-primary);font:500 11.5px var(--font-mono);max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:middle"
          >
            <i class="fas fa-paperclip" style="font-size:14px;flex-shrink:0" />
            <span style="overflow:hidden;text-overflow:ellipsis">{basename(ctxFile)}</span>
            {ctxRange && <span style="opacity:0.75;flex-shrink:0">· {ctxRange}</span>}
          </span>
        )}
        {interrupted && (
          <span
            class="user-interrupted-badge"
            title="Request was cancelled by Esc before the model finished"
            style="margin-left:8px;padding:1px 6px;border-radius:var(--radius-xs);background:var(--tint-orange-soft);color:var(--accent-orange-dark);font-size:var(--fs-xs);font-weight:600;letter-spacing:0.02em;"
          >
            <i class="fas fa-ban" style="font-size:12px;margin-right:4px" />
            interrupted
          </span>
        )}
        {skipped && (
          <span
            class="user-skipped-badge"
            title="You skipped the AskUserQuestion prompt — model continued without your answer"
            style="margin-left:8px;padding:1px 6px;border-radius:var(--radius-xs);background:var(--tint-primary-medium);color:var(--accent-primary);font-size:var(--fs-xs);font-weight:600;letter-spacing:0.02em;"
          >
            <i class="fas fa-forward" style="font-size:12px;margin-right:4px" />
            skipped
          </span>
        )}
      </div>
      {(mediaBlocks.length > 0 || uploads.files.length > 0) && (
        <div class="user-media-blocks">
          {mediaBlocks.length > 0 && <ToolResultBlock block={{ type: 'tool_result', content: mediaBlocks }} />}
          {uploads.files.map((file, i) => <UploadImage key={file + i} file={file} kind={entry.attachmentKinds?.[i]} />)}
        </div>
      )}
      {displayText && (
        <div class="user-message-body">
          {!entry.submissionId && displayText.length <= 16_000 && hasCliXmlTags(displayText)
            ? <CliXmlContent text={displayText} />
            : <BoundedUserText text={displayText} stateKey={`${activeTabId.value}:${entry.submissionId ?? entry.uuid ?? entry.timestamp ?? displayText.slice(0, 100)}`} />}
        </div>
      )}
      </div>
      <SubmissionBadge entry={entry} />
    </div>
  )
}
