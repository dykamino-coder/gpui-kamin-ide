import type { JSX } from 'preact'
import { JsonlTextBlock } from './JsonlTextBlock'
import { activeTabId } from '../../signals/tabs'
import { thinkingExpandedByTab } from '../../signals/thinking-display'

/** "thought 4 s" from the CLI's thinkingDurationMs; plain "thought" without it. */
export function thoughtLabel(durationMs?: number): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return 'thought'
  return `thought ${Math.max(1, Math.round(durationMs / 1000))} s`
}

/** Model thinking, folded by default: one quiet row with a brain mark and
 *  "thought N s" ("thinking…" while the block streams); a click or Enter on
 *  the row unfolds the whole text, drawn by the same markdown renderer and
 *  typography as the answer, full width, never truncated. The fold is a
 *  native `<details>`; a native CLI preference can change its initial fold.
 *
 *  Thinking the API returned without text (a signature only, INC-2026-0098)
 *  draws the same row with nothing to unfold, so the reader still sees that
 *  the model thought here. While a block streams, its text may simply not
 *  have arrived yet, so it draws nothing. `redacted_thinking` keeps its own
 *  compact fallback in ContentBlocks. */
export function ThinkingBlock(
  { thinking, isStreaming, durationMs, expanded, stepExpansion }: {
    thinking: string; isStreaming?: boolean; durationMs?: number; expanded?: boolean
    stepExpansion?: { expanded: boolean; onToggle: (open: boolean) => void }
  },
): JSX.Element | null {
  const tabId = activeTabId.value
  const open = stepExpansion?.expanded ?? (tabId ? thinkingExpandedByTab.value.get(tabId) : undefined) ?? expanded
  if (!thinking || !thinking.trim()) {
    if (isStreaming) return null
    const label = thoughtLabel(durationMs)
    return (
      <div class="block-thinking thinking-hidden">
        <i class="fas fa-brain thinking-mark" role="img" aria-label="Thinking" title="Thinking" />
        <span class="thinking-note" title="The model's thinking was not returned as text">{label}</span>
      </div>
    )
  }
  return (
    <details class="block-thinking thinking-fold" open={open} onToggle={event => {
      const next = event.currentTarget.open
      if (stepExpansion && next !== open) stepExpansion.onToggle(next)
    }}>
      <summary class="thinking-summary" title="Show or hide the model's thinking">
        <i class="fas fa-brain thinking-mark" role="img" aria-label="Thinking" />
        <span class="thinking-note">{isStreaming ? 'thinking…' : thoughtLabel(durationMs)}</span>
        <i class="fas fa-chevron-right thinking-chevron" aria-hidden="true" />
      </summary>
      <JsonlTextBlock text={thinking} isStreaming={isStreaming} />
    </details>
  )
}
