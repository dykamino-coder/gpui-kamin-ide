import { submissions } from '../../signals/submissions'
import type { JSX } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { chatOpened, renderCommitted } from '../../lib/chat-perf'
import { firstScreenShown } from '../../lib/first-screen'
import { compactSegments, activeSegmentIdx, activeSegmentTsByTab } from '../../signals/compact-segments'
import { activeResumeMissing, activeTabId, tabs } from '../../signals/tabs'
import {
  jsonlEntriesByTab,
  getJsonlGeneration,
  getJsonlStructureVersion,
  archivedRange,
} from '../../signals/jsonl'
import { boundTabId } from '../../signals/session-binding'
import { ImageProgress } from './ImageProgress'
import { compactingTabs } from '../../signals/compaction'
import { useBridge } from '../../hooks/useBridge'
import { PreparedJsonlRow, prepareJsonlRow } from './JsonlEntry'
import type { JsonlEntryData } from '../../types/jsonl'
import { useChatScrollPin, NEAR_TOP_PX } from './useChatScrollPin'
import { rowKey } from './scroll-anchor'
import { viewportUnfilled } from './fill-viewport'
import { getRenderModel } from './derived-cache'
import { isApiErrorEntry } from './prepare-jsonl-entries'
import { useHistoryPaging } from './useHistoryPaging'
import { useMovingWindow, MAX_DRAWN_ROWS } from './useMovingWindow'
import { selectDrawableWindow } from './render-window'
import { noteChatWindow } from './chat-window-diag'
import { DeliveryAnnouncer } from './DeliveryAnnouncer'
import { chatAtBottom, tabWorking } from '../../signals/ui'
import { foldHolding } from './turn-steps'
import { turnBoundaryContext } from './turn-boundary-context'
import { setShownFolds } from '../../signals/turn-steps'
import { hideSystemLines, setHideSystemLines } from '../../signals/system-lines'
import { displayRows, type DisplayRows } from './display-rows'
import { FilteredEmptyState } from './FilteredEmptyState'
import { EmptyState } from '../ui/EmptyState'
import { replayProgressByTab, setReplayProgress } from '../../signals/replay-progress'
import { markOpen } from '../../signals/open-timeline'
import { useJsonlReplay } from './useJsonlReplay'
import { HistoryLoadState } from './HistoryLoadState'
import { clearTabLoad, failTabLoad, OFFLINE_HISTORY_REASON, STALLED_REASON, tabLoadFailures, UNKNOWN_TAB_REASON } from '../../signals/tab-load'
import styles from './JsonlViewer.module.css'

// Pure SAFETY fallback: only drop "Loading conversation…" if replay-complete
// never arrives (host stall / a session that didn't re-emit). Real sessions
// clear it the instant their first entry lands (the replay sends current-dialog
// FIRST and is now backpressure-paced so that batch arrives fast), so this timer
// should almost never fire. It was 8s, which on a big session could elapse
// BEFORE the first batch and flash the "empty session" placeholder mid-replay
// (the same premature-drop the console overlay had) — give it real headroom.
const REPLAY_WATCHDOG_MS = 20_000
export function JsonlViewer(): JSX.Element {
  const renderStart = performance.now()
  const drawnRowsRef = useRef(0)
  const bridge = useBridge()
  const currentTabId = activeTabId.value
  const missing = activeResumeMissing.value
  // A mounted vnode links back to its siblings and their DOM. Cache the row's
  // render function instead; a stable draw prop lets Preact skip unchanged rows.
  const rowCacheRef = useRef(new Map<string, { entry: JsonlEntryData; draw: ReturnType<typeof prepareJsonlRow>; ver: string }>())
  const displayRef = useRef<DisplayRows | undefined>(undefined)
  // Tab whose JSONL is still replaying (no entries yet). Lets us show a
  // "Loading conversation…" cue instead of the "empty session" placeholder —
  // a large session's replay otherwise looks identical to a brand-new session.
  const [replayingTab, setReplayingTab] = useState<string | null>(currentTabId)
  const currentEntries = currentTabId ? (jsonlEntriesByTab.value.get(currentTabId) ?? []) : []

  const segment = currentTabId ? archivedRange(currentTabId) : null
  const generation = currentTabId ? getJsonlGeneration(currentTabId) : 0
  // An archived view of the first segment has an EMPTY start timestamp, so
  // 'archived or not' is part of the key, not implied by it.
  const shownSegment =
    (segment == null ? 'live' : 'archived:' + segment.fromTs + ':' + segment.toTs) +
    '|' +
    ((currentTabId && activeSegmentTsByTab.value.get(currentTabId)) || '')
  const moving = useMovingWindow(currentTabId, shownSegment, generation)
  const paging = useHistoryPaging(bridge, currentTabId, shownSegment, generation, {
    ...moving, hasNewer: () => moving.hasNewer,
  })
  const { containerRef } = useChatScrollPin(currentTabId ?? undefined, currentEntries, paging.older, shownSegment, {
    onNearBottom: paging.newer, onJumpEnd: paging.jumpToEnd, hasNewer: paging.hasNewer,
  })
  const attachContainer = (el: HTMLDivElement | null): void => {
    containerRef.current = el
    moving.container.current = el
  }
  // The page's own timeline of this render: build + commit, markdown, layout.
  useLayoutEffect(() => {
    renderCommitted(renderStart, drawnRowsRef.current)
    if (drawnRowsRef.current > 0) firstScreenShown()
  })

  useEffect(() => {
    if (!currentTabId) return
    chatOpened()
    rowCacheRef.current.clear()
  }, [currentTabId])

  // Publish what this viewer is actually SHOWING. Until it matches the active
  // session the composer must not send: during a big session's replay the screen
  // still holds the previous conversation while `activeTabId` already points at
  // the new one, and a message typed against what is visible would be delivered
  // to a session the user cannot see. Bound once the entries are up, or once the
  // replay reports completion (a genuinely empty session binds too).
  // Tabs whose replay reported completion while they were NOT the active tab.
  // The status handler used to bail on that mismatch and the server never
  // re-sends, so a session that finished a beat before the switch committed
  // could never bind — cover up and Send dead for the rest of the session.
  const replayDoneTabs = useJsonlReplay(bridge, currentTabId, setReplayingTab)

  useLayoutEffect(() => {
    if (!currentTabId) {
      boundTabId.value = null
      return
    }
    markOpen(currentTabId, 'activate')
    // Bind ONLY on real on-screen content. The old `replayingTab !== currentTabId`
    // clause was TRUE in the stale window right after a switch — the new tab's
    // `setReplayingTab` hasn't committed yet — so the viewer reported it was
    // "showing" the new session while the OLD transcript was still painted,
    // lifting the host switch-cover for a beat (the "previous chat flashes for a
    // couple seconds" report). The empty-but-complete case binds from the
    // replay-complete handler below instead, so a genuinely empty session still
    // clears the cover.
    if (currentEntries.length > 0) {
      markOpen(currentTabId, 'first-entries')
      boundTabId.value = currentTabId
      markOpen(currentTabId, 'bound')
      return
    }
    // …or the replay already finished while this tab was in the background (see
    // `replayDoneTabs`): the completion will never be re-sent, so bind on entry.
    if (replayDoneTabs.has(currentTabId)) {
      boundTabId.value = currentTabId
      markOpen(currentTabId, 'bound')
    }
  }, [currentTabId, currentEntries.length])

  // Tell the host the same thing. It repaints its session list and titlebar the
  // instant a session is clicked, while this iframe still holds the previous
  // transcript until the replay lands — and until now nothing carried that fact
  // out of the frame, so no host surface could show the gap or notice a
  // divergence that never closed. Only the chat reports; the tools panels do not
  // display a transcript and would just contradict it.
  const bound = boundTabId.value
  useLayoutEffect(() => {
    if (!bound || bound !== currentTabId) return
    try {
      bridge.reportBoundTab?.(bound)
    } catch {
      /* older host without the channel */
    }
  }, [bound, currentTabId])

  // A missing conversation already has recovery actions in the composer.
  useEffect(() => {
    if (missing || replayingTab !== currentTabId || currentEntries.length > 0) return
    const t = window.setTimeout(() => {
      markOpen(currentTabId, 'watchdog-giveup')
      setReplayingTab((cur) => (cur === currentTabId ? null : cur))
      if (currentTabId) {
        // Giving up is a visible failure with a retry, not an empty chat.
        failTabLoad(currentTabId, STALLED_REASON)
        setReplayProgress(currentTabId, null) // a stalled replay must not leave the bar frozen
        // NOT bound: a timeout does not prove the history is empty, and Send must
        // not act on a conversation the user cannot see. The failure with Retry
        // explains the held composer (its draft is kept); the replay's real
        // outcome — entries or a confirmed empty completion — binds.
      }
    }, REPLAY_WATCHDOG_MS)
    return () => window.clearTimeout(t)
  }, [replayingTab, currentTabId, currentEntries.length, missing])

  // Expose entries for input history (lazy seed)
  if (currentTabId) {
    ;(window as any).__jsonlEntries = (window as any).__jsonlEntries || {}
    ;(window as any).__jsonlEntries[currentTabId] = currentEntries
  }

  // Compact-segment tab state lives in signals/compact-segments.ts so the
  // tab strip can render above ChatHeader (outside the scrolling .chat-panel)
  // instead of inside this container.
  const segs = compactSegments.value
  const segIdx = activeSegmentIdx.value
  // NO auto-jump effect here any more. It pinned the "latest" index into a map
  // AFTER the commit, so the render that had just used the stale index painted
  // the wrong conversation for a frame — and during reverse-load (older segments
  // stream in behind the current one) that fired on every batch, which is the
  // "chat jumps back to the previous conversation while loading" the user saw.
  // `activeSegmentIdx` now defaults to the latest DURING render, so the end of
  // the chat is correct on the first paint and history landing behind it can't
  // move the view.

  // The viewer only ever RENDERS the active compact segment (older segments are
  // behind the tab strip). The heavy pipeline — merge/group over the segment
  // slice, the whole-history tool-result map, the chain walk, AND the whole
  // visibility pass (uuids-in-range, interrupt/skip flags, chain-membership
  // filter) — is built and cached by `getRenderModel`, keyed on a per-tab
  // STRUCTURE version. While structure is unchanged (a 30×/s streaming text
  // delta), the cached model is reused and only the live stub objects are
  // re-pointed (O(tail)); a real shape change (batch append) recomputes. This
  // is what stops a huge session freezing mid-answer — the recompute no longer
  // runs over the whole segment on every stream frame.
  const structureVersion = currentTabId ? getJsonlStructureVersion(currentTabId) : 0
  const model = getRenderModel(currentTabId ?? '', currentEntries, segs, segIdx, structureVersion)
  const { toolResults } = model
  const receipts = currentTabId && segIdx >= segs.length - 1 ? submissions.value.get(currentTabId) : undefined
  const hideSys = hideSystemLines.value
  const working = currentTabId ? (tabWorking.value.get(currentTabId) ?? false) : false
  const display = displayRows(
    model, currentEntries, receipts, hideSys, working, turnBoundaryContext(currentTabId), displayRef.current,
  )
  displayRef.current = display
  const { rows: displayedEntries, folds, hiddenSystemCount, hasPending, ver } = display
  useLayoutEffect(() => setShownFolds(uuid => foldHolding(folds, uuid)), [folds])

  const replayPct = currentTabId ? replayProgressByTab.value.get(currentTabId) : undefined
  // ONE loading rule: the cover shows only when there is NOTHING to paint.
  // Content — the retained per-session store or the disk mirror's tail — always
  // wins; the network replay then tops it up silently (the store dedups on
  // uuid/_ord), so an already-painted conversation is never hidden behind a
  // loader again. The old behaviour covered the whole panel for the entire
  // replay to hide a mis-ordered mirror tail; readTail is timestamp-ordered now,
  // so the tail it paints IS the real end of the chat.
  const loadFailure = currentTabId ? tabLoadFailures.value.get(currentTabId) : undefined
  const unknownTab = loadFailure === UNKNOWN_TAB_REASON
  const historyOffline = loadFailure === OFFLINE_HISTORY_REASON
  const loadKind = unknownTab ? 'unknown-tab' : historyOffline ? 'offline' : 'failed'
  const retryLoad = (reconnect: boolean): void => {
    if (!currentTabId || activeTabId.peek() !== currentTabId) return
    // A tab the host does not hold cannot load on retry: close it, which the
    // host confirms with tab:closed and every view drops the row.
    if (unknownTab) {
      bridge.closeTab(currentTabId)
      return
    }
    clearTabLoad(currentTabId)
    setReplayingTab(currentTabId)
    const tab = tabs.peek().find((t) => t.id === currentTabId)
    if (historyOffline || (reconnect && tab?.status === 'connecting' && tab.retryAttempt)) {
      // Asking the host again would get the same answer: the history only
      // comes over a connection. Connect the chat the way typing does — a
      // restored (dormant) chat attaches to its conversation; any other
      // offline chat reconnects. Its replay then fills the view.
      if (tab?.dormant) bridge.warmSession(currentTabId)
      else bridge.reconnectTab(currentTabId)
      return
    }
    bridge.requestJsonlReplay(currentTabId)
  }
  const loadingUnderway = replayPct !== undefined || replayingTab === currentTabId
  const empty = currentEntries.length === 0 && !hasPending
  const showCover = empty && !missing && loadingUnderway
  // History still streaming in behind visible content — show only a thin
  // unobtrusive progress strip (rendered outside the scroller below).
  const silentTopUpPct = currentEntries.length > 0 ? replayPct : undefined
  // Live diagnostics for a stuck cover — readable from outside via the shell's
  // wvjs probe, because this webview has no devtools in the CEF port.
  ;(window as any).__coverDiag = {
    showCover,
    replayingTab,
    currentTabId,
    replayPct,
    entries: currentEntries.length,
    // peek(): диагностике подписка не нужна — .value ререндерил самый
    // тяжёлый компонент на каждую запись tabs (реконнект-флап, смена title).
    tabs: tabs.peek().map((t) => t.id.slice(0, 8)),
  }

  // Page older history without a scroll gesture while the drawn rows do not
  // fill the viewport (fill-viewport.ts): nothing can be scrolled there, so the
  // scroll-up loader never runs. Re-checked after every change of the window —
  // each landed page or grown cap re-runs this until the panel overflows or the
  // start is reached. Measured after layout, hence the frame.
  useEffect(() => {
    if (!currentTabId || loadingUnderway || currentEntries.length === 0) return
    const raf = requestAnimationFrame(() => {
      const host = containerRef.current?.closest('.chat-panel') as HTMLElement | null | undefined
      if (!host) return
      if (viewportUnfilled(host.scrollHeight, host.clientHeight, NEAR_TOP_PX)) paging.older()
    })
    return () => {
      cancelAnimationFrame(raf)
    }
  }, [currentTabId, segment, currentEntries, moving.revision, loadingUnderway, hideSys, paging.retry])

  return (
    <>
      <DeliveryAnnouncer />
      {silentTopUpPct !== undefined && (
        // Silent top-up: history is still arriving behind content that is
        // already on screen. Anchored to .chat-panel (position:relative), not
        // the scroller, so it doesn't scroll away.
        <div style="position:absolute;top:0;left:0;right:0;height:3px;z-index:6;pointer-events:none">
          <div
            style={`width:${String(silentTopUpPct)}%;height:100%;background:var(--accent-primary);opacity:.5;transition:width .25s`}
          />
        </div>
      )}
      <div ref={attachContainer} class={styles.container}>
        {empty && missing ? null : showCover || (empty && currentTabId && loadFailure) ? (
          <HistoryLoadState key={currentTabId ?? ''} tabId={currentTabId} pct={replayPct}
            reason={showCover ? undefined : loadFailure} kind={loadKind} onAction={retryLoad} />
        ) : empty ? (
          <EmptyState title="No messages yet." />
        ) : (
          (() => {
            type Prepared = {
              entry: JsonlEntryData
              rendered: any
              isAssistant: boolean
            }

            // `visibleMerged` (segment-scoped, visibility-filtered, interrupt/skip
            // flagged) and `ver` come from the cached render model above. Mount only
            // the most-recent `renderCap` rows that DRAW (the rest stay behind the
            // "earlier messages" affordance) so a huge session doesn't build
            // thousands of DOM nodes in one synchronous pass. A row that renders
            // nothing never takes a slot (render-window.ts, INC-2026-0071): a tail
            // of counted-but-empty rows used to mount nothing under the pill.
            const total = displayedEntries.length

            // Per-entry render cache. A committed row's rendered
            // output changes when its immutable entry changes (including older-page
            // fusion under the same UUID), or when tool results/flags change.
            const cache = rowCacheRef.current
            // The in-flight turn — last assistant + any trailing attachment/system
            // rows the CLI appends after it — churns through the stub→canonical
            // hand-off and must never be cached. Keep a generous uncached tail that
            // comfortably exceeds the trailing-metadata a single turn appends.
            const LIVE_TAIL_UNCACHED = 12
            const liveCutoff = total - LIVE_TAIL_UNCACHED
            const usedCacheKeys = new Set<string>()

            const renderRow = (e: JsonlEntryData, i: number): JSX.Element | null => {
              // Collapse consecutive system/api_error retries — only the last is
              // interesting (latest attempt + most recent timestamp). Earlier
              // ones are pure noise during rate-limit back-off storms.
              if (isApiErrorEntry(e) && i + 1 < total && isApiErrorEntry(displayedEntries[i + 1]!)) return null
              const cacheKey = e.uuid ?? e.message?.id
              const cacheable = cacheKey != null && i < liveCutoff && !e.__streaming
              let draw: ReturnType<typeof prepareJsonlRow>
              if (cacheable && cacheKey != null) {
                usedCacheKeys.add(cacheKey)
                let row = cache.get(cacheKey)
                if (!row || row.entry !== e || row.ver !== ver) {
                  row = { entry: e, draw: prepareJsonlRow({ entry: e, toolResults }), ver }
                  cache.set(cacheKey, row)
                }
                draw = row.draw
              } else {
                draw = prepareJsonlRow({ entry: e, toolResults })
              }
              return draw ? <PreparedJsonlRow draw={draw} /> : null
            }
            const end = moving.end(displayedEntries)
            const win = selectDrawableWindow(displayedEntries, MAX_DRAWN_ROWS, renderRow, end)
            moving.record(displayedEntries, win, end)
            const hiddenCount = win.start
            drawnRowsRef.current = win.drawn.length
            const prepared: Prepared[] = win.drawn.map(({ index, value }) => {
              const e = displayedEntries[index]!
              // tool_group renders as an assistant-styled card, so treat it the
              // same for the merge-chain logic below.
              return {
                entry: e,
                rendered: value,
                isAssistant: e.type === 'assistant' || e.type === 'tool_group',
              }
            })
            noteChatWindow({
              storeRows: currentEntries.length,
              projectedRows: total,
              drawnRows: prepared.length,
              nullRows: win.nullRows,
              hiddenRows: hiddenCount,
              renderCap: MAX_DRAWN_ROWS,
              segments: segs.length,
              latestSegment: segs.length === 0 || segIdx === segs.length - 1,
            })

            // Evict cache keys not rendered this pass. Bounds the cache to the
            // render window (fixes unbounded growth on long sessions) AND drops
            // stale entries: multi-block fusion adopts a new uuid per JSONL line so
            // intermediate steps leave dead keys, and an entry cached while hidden
            // is dropped so a later "show earlier" reveal re-renders it fresh.
            if (cache.size > usedCacheKeys.size) {
              for (const k of cache.keys()) if (!usedCacheKeys.has(k)) cache.delete(k)
            }

            // Keep the in-flight turn opted OUT of content-visibility so it keeps
            // painting through the stub→canonical hand-off (auto would collapse it
            // to its 80px intrinsic placeholder while off-screen). Cover the last
            // assistant entry AND everything after it — the CLI appends trailing
            // attachment/system rows, so the response isn't necessarily the very
            // last entry.
            const liveEntries = new Set<unknown>()
            {
              let li = -1
              for (let i = prepared.length - 1; i >= 0; i--) {
                if (prepared[i]!.isAssistant) {
                  li = i
                  break
                }
              }
              const from = li >= 0 ? li : prepared.length - 1
              for (let i = Math.max(0, from); i < prepared.length; i++) liveEntries.add(prepared[i]!.entry)
            }

            // Group consecutive assistant-like entries into a single container
            // — a real DOM wrapper that owns the bg + shadow, so the run reads
            // as one fused card instead of N siblings juggling merge classes.
            const out: JSX.Element[] = []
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
                    key={`asst-run-${rowKey(run[0]?.entry) ?? `i${runStart}`}`}
                    class="asst-merge-container"
                  >
                    {run.map((rp, ri) => {
                      const mergeTop = ri > 0
                      const mergeBottom = ri < run.length - 1
                      const cls = [
                        styles.entryWrapper,
                        rp.entry.__streaming || liveEntries.has(rp.entry) ? styles.liveEntry : '',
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
                          key={rowKey(rp.entry) ?? ri}
                          class={cls}
                          data-row-key={rowKey(rp.entry) ?? undefined}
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
                const wrapCls = liveEntries.has(p.entry)
                  ? `${styles.entryWrapper} ${styles.liveEntry}`
                  : styles.entryWrapper
                out.push(
                  // _ord стабилен в сторе — индексный фолбэк ремаунтил uuid-less строки при
                  // prepend скролл-апа ровно в момент якорения вьюпорта (аудит #70 D8)
                  <div key={rowKey(p.entry) ?? i} class={wrapCls} data-row-key={rowKey(p.entry) ?? undefined}>
                    {p.rendered}
                  </div>,
                )
              }
            }
            // Passive "more above" hint for the windowed-off older entries. No
            // button to click — the scroll host auto-loads the next chunk as the
            // user scrolls near the top (useChatScrollPin → onNearTop). Kept as a
            // muted spinner so the user knows scrolling up will reveal more.
            // Nothing in the projection draws (or it is empty) while the store holds
            // rows: say so instead of leaving a blank panel. noteChatWindow above
            // counts it as an episode only when the projection had rows to draw;
            // a housekeeping-only store is a placeholder render.
            if (prepared.length === 0) {
              return (
                <FilteredEmptyState hiddenCount={hiddenSystemCount} onShow={() => setHideSystemLines(false, bridge)} />
              )
            }
            if (hiddenCount > 0) {
              out.unshift(
                <div
                  key="__more-above"
                  style="display:flex;align-items:center;justify-content:center;gap:8px;padding:10px 0 6px;color:var(--text-disabled);font-size:var(--fs-xs)"
                >
                  <i class="fas fa-spinner fa-spin" style="font-size:12px" />
                  <span>
                    {hiddenCount} earlier {hiddenCount === 1 ? 'message' : 'messages'} — scroll up to load
                  </span>
                </div>,
              )
            }
            return out
          })()
        )}
        <ImageProgress tabId={currentTabId} />
        {currentTabId && compactingTabs.value.has(currentTabId) && (
          <div
            role="status"
            style="display:flex;align-items:center;gap:8px;padding:10px 4px 2px;color:var(--text-muted);font-size:var(--fs-xs)"
          >
            <i class="fas fa-spinner fa-spin" style="font-size:12px" aria-hidden="true" />
            <span>Compacting conversation…</span>
          </div>
        )}
        {/* Tail spacer — gives the user a few extra pixels of scroll past the
          last message so the bottom card edge isn't pinned to the input bar
          and feels less cramped. */}
        <div aria-hidden="true" style="height:20px;flex-shrink:0" />
      </div>
    </>
  )
}
