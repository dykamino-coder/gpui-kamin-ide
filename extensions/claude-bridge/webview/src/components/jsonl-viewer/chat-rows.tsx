import type { JSX } from 'preact'
import { ActivityStrip } from '../chat-header/ActivityStrip'
import { EmptyState } from '../ui/EmptyState'
import { isAssistantRow } from './assistant-runs'
import { noteChatWindow } from './chat-window-diag'
import { type RenderModel, isTurnSteps, type TurnStepsEntry } from '@kamin/bridge-client/chat-view'
import type { useHistoryProjection } from './history-projection'
import type { useHistoryWindow } from './history-window'
import { type ChatRowCache, prepareChatWindow } from './prepare-chat-window'
import { rowKey } from './scroll-anchor'
import styles from './JsonlViewer.module.css'

type Timeline = ReturnType<typeof useHistoryProjection>

/** The status line of the running turn, at the end of the chat or in the slot of its steps. */
export function liveActivity(
  tab: string | null, model: RenderModel, endOf: Timeline['endOf'], fold?: TurnStepsEntry, index?: number,
): JSX.Element {
  return (
    <ActivityStrip key={`live:${tab}`} rows={model.visibleMerged} results={model.toolResults} fold={fold}
      history={fold && index !== undefined ? { index, end: endOf(fold), key: rowKey(fold) ?? undefined } : undefined} />
  )
}

/** The mounted rows of the chat with the spacers around them. Draws outside
 *  `JsonlViewer` on purpose: a closure made here ends with the render, while an
 *  effect of the component can keep everything the component's closures use. */
export function chatRows(opts: {
  tab: string | null
  cache: ChatRowCache
  model: RenderModel
  timeline: Timeline
  viewport: ReturnType<typeof useHistoryWindow>
  ver: string
  working: boolean
  showActivity: boolean
  held: number
  renderCap: number
  segments: number
  latestSegment: boolean
}): { out: JSX.Element[]; hidden: number; drawn: number } {
  const { tab, model, timeline, viewport, showActivity } = opts
  const { rows: displayedEntries, endOf } = timeline
  const activity = (fold?: TurnStepsEntry, index?: number) => liveActivity(tab, model, endOf, fold, index)
  const out: JSX.Element[] = []
  // `visibleMerged` (segment-scoped, visibility-filtered, interrupt/skip
  // flagged) and `ver` come from the cached render model. Mount only drawable
  // rows in the current viewport with a margin on both sides, so a huge session
  // doesn't build thousands of DOM nodes in one synchronous pass. A row that
  // renders nothing never takes a slot (render-window.ts). The trailing fold
  // shares the status slot. Counting it against the row limit would evict the
  // first mounted message when the first tool arrives.
  const last = displayedEntries.at(-1)
  const slots = showActivity && !viewport.bottom && last && isTurnSteps(last)
    ? { ...viewport, limit: viewport.limit + 1 }
    : viewport
  const win = prepareChatWindow(opts.cache, displayedEntries, slots, opts.ver, model.toolResults, opts.working)
  const prepared = win.drawn.map(({ index, value }) => {
    const e = displayedEntries[index]!
    return { index, entry: e, rendered: value, isAssistant: isAssistantRow(e) }
  })
  noteChatWindow({
    storeRows: opts.held,
    projectedRows: displayedEntries.length,
    drawnRows: prepared.length,
    nullRows: win.nullRows,
    hiddenRows: win.start,
    renderCap: opts.renderCap,
    segments: opts.segments,
    latestSegment: opts.latestSegment,
  })

  // Keep the in-flight turn opted OUT of content-visibility so it keeps
  // painting through the stub→canonical hand-off (auto would collapse it
  // to its 80px intrinsic placeholder while off-screen). Cover the last
  // assistant entry AND everything after it — the CLI appends trailing
  // attachment/system rows, so the response isn't necessarily the very
  // last entry.
  const liveFrom = prepared.filter((row) => row.isAssistant).at(-1)?.index ?? prepared.at(-1)?.index ?? 0
  // The steps before it may have been the live line a moment ago. The question of
  // a side answer stands between the two.
  const lastSteps = prepared.filter((row) => row.index < liveFrom && isTurnSteps(row.entry)).at(-1)?.index

  // Group consecutive assistant-like entries into a single container
  // — a real DOM wrapper that owns the bg + shadow, so the run reads
  // as one fused card instead of N siblings juggling merge classes.
  const runKey = opts.cache.runs.next()
  let hasActivity = false
  let runStart = -1
  for (let i = 0; i <= prepared.length; i++) {
    const p = prepared[i]
    if (p?.isAssistant) {
      if (runStart < 0) runStart = i
      continue
    }
    if (runStart >= 0) {
      const run = prepared.slice(runStart, i)
      out.push(
        <div
          key={runKey(run.map((rp, ri) => String(rp.entry.message?.id ?? rp.entry.uuid ?? (rp.entry as { _ord?: number })._ord ?? `i${runStart + ri}`)))}
          class="asst-merge-container"
        >
          {run.map((rp, ri) => {
            const mergeTop = ri > 0
            const mergeBottom = ri < run.length - 1
            const cls = [
              styles.entryWrapper,
              rp.entry.__streaming || rp.index >= liveFrom ? styles.liveEntry : '',
              mergeTop ? 'asst-merge-top' : '',
              mergeBottom ? 'asst-merge-bottom' : '',
            ]
              .filter(Boolean)
              .join(' ')
            return (
              // Key on message.id (stable through the stub→canonical
              // merge) not uuid — the merge swaps the synthetic
              // `stream-<id>` uuid for the real one, and a key change
              // would REMOUNT the bubble (unmount+mount), making the
              // finished answer visibly vanish then reappear.
              <div
                key={rp.entry.message?.id ?? rp.entry.uuid ?? (rp.entry as { _ord?: number })._ord ?? ri}
                class={cls}
                data-history-index={rp.index} data-history-end={endOf(rp.entry)} data-row-key={rowKey(rp.entry) ?? undefined}
              >
                {rp.rendered}
              </div>
            )
          })}
        </div>,
      )
      runStart = -1
    }
    if (p) {
      // The live line occupies the actual step slot, including its
      // scroll anchor. It stays above any queued follow-up.
      if (showActivity && isTurnSteps(p.entry) && p.entry._turnSteps.running) {
        out.push(activity(p.entry, p.index))
        hasActivity = true
        continue
      }
      // The live fold moves to an ordinary wrapper when prose follows.
      // Its expanded contents must keep their real height on that first frame.
      const wrapCls = p.index === lastSteps || p.index >= liveFrom
        ? `${styles.entryWrapper} ${styles.liveEntry}`
        : styles.entryWrapper
      out.push(
        // _ord is stable in the store. A fallback to the index mounted rows without a
        // uuid again when older ones came in front, just while the viewport was held.
        <div key={p.entry.uuid ?? (p.entry as { _ord?: number })._ord ?? i} class={wrapCls} data-history-index={p.index} data-history-end={endOf(p.entry)} data-row-key={rowKey(p.entry) ?? undefined}>
          {p.rendered}
        </div>,
      )
    }
  }
  if (prepared.length === 0) {
    out.push(<EmptyState key="empty" title="No messages yet." />)
  }
  if (showActivity && !hasActivity && !viewport.bottom) out.push(activity())
  const top = viewport.top(win.start)
  if (top) out.unshift(<div key="pad-top" aria-hidden="true" data-window-start={win.start} style={{ height: top }} />)
  if (viewport.bottom) out.push(<div key="pad-bottom" aria-hidden="true" data-window-end={viewport.end} style={{ height: viewport.bottom }} />)
  // Rows the leading spacer stands for are not hidden: a larger cap would not add them.
  const hidden = Math.min(win.start, Math.max(0, displayedEntries.length - timeline.cap))
  return { out, hidden, drawn: prepared.length }
}
