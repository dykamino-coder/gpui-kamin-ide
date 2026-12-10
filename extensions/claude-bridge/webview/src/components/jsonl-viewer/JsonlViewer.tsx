import { submissions, pendingSubmissionRows, mergeSubmissionRows } from '../../signals/submissions'
import type { JSX } from 'preact'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { chatOpened, renderCommitted } from '../../lib/chat-perf'
import { firstScreenShown } from '../../lib/first-screen'
import { compactSegments, activeSegmentIdx, activeSegmentTsByTab } from '../../signals/compact-segments'
import { activeTabId, tabs } from '../../signals/tabs'
import {
  jsonlEntriesByTab,
  getJsonlGeneration,
  getJsonlStructureVersion,
  tabNeedsRefill,
  clearRefillDebt,
  prependJsonlEntries,
  trimTabToWindow,
  archivedViewTs,
  STORE_WINDOW,
  STORE_SLACK,
  SCROLL_UP_MAX,
} from '../../signals/jsonl'
import { boundTabId } from '../../signals/session-binding'
import { compactingTabs } from '../../signals/compaction'
import { useBridge } from '../../hooks/useBridge'
import { JsonlEntry } from './JsonlEntry'
import type { JsonlEntryData } from '../../types/jsonl'
import { useChatScrollPin, NEAR_TOP_PX } from './useChatScrollPin'
import { anchorWindowCap, rowKey } from './scroll-anchor'
import { tabScrollMemory } from '../../signals/scroll-memory'
import { viewportUnfilled, olderPageIsStale, olderPageOutcome } from './fill-viewport'
import { getRenderModel } from './derived-cache'
import { isApiErrorEntry } from './prepare-jsonl-entries'
import { shouldShrinkWindow } from './shrink-window'
import { selectDrawableWindow } from './render-window'
import { noteChatWindow } from './chat-window-diag'
import { DeliveryAnnouncer } from './DeliveryAnnouncer'
import { chatAtBottom, tabWorking } from '../../signals/ui'
import { foldHolding, foldTurnSteps, type TurnStepsEntry } from './turn-steps'
import { turnBoundaryContext } from './turn-boundary-context'
import { setShownFolds } from '../../signals/turn-steps'
import { hideSystemLines, setHideSystemLines } from '../../signals/system-lines'
import { isHideableSystemLine } from './system-line-filter'
import { FilteredEmptyState } from './FilteredEmptyState'
import { replayProgressByTab, setReplayProgress } from '../../signals/replay-progress'
import { mcpLoading } from '../../signals/connection'
import {
  markOpen,
  formatOpenTimeline,
  lastOpenPhase,
  stalledForMs,
  openTimelineTick,
} from '../../signals/open-timeline'
import { LoadingCue } from '../common/LoadingCue'
import { useJsonlReplay } from './useJsonlReplay'
import { HistoryLoadFailure } from './HistoryLoadFailure'
import { clearTabLoad, failTabLoad, OFFLINE_HISTORY_REASON, STALLED_REASON, tabLoadFailures, UNKNOWN_TAB_REASON } from '../../signals/tab-load'
import styles from './JsonlViewer.module.css'

// Cap how many (visible) entries actually mount as DOM. A large session has
// thousands of entries; mounting them all in one synchronous render pass froze
// the shared renderer thread for seconds (content-visibility skips paint, not
// the vnode/DOM build). We mount the most-recent `renderCap` and offer a "show
// earlier" affordance — the chat is pinned to the bottom, so the recent turns +
// any live stream are always in the window. Bumped in chunks on demand.
const INITIAL_RENDER_CAP = 150
const RENDER_CAP_STEP = 400
// How many older records to pull from disk per scroll-up page, once the store's
// own window is exhausted (the windowed-store scroll-up — see onNearTop).
const OLDER_PAGE = 400
// STORE_WINDOW / STORE_SLACK / SCROLL_UP_MAX — the resident-store bounds. They
// live in signals/jsonl (the layer that owns the store and now enforces the same
// cap on background tabs the viewer never mounts); imported so the reader-aware
// bottom-trim below and the signal-layer backstop share one policy.
// The cap only ever grew. Reading back through a long session raises it 400 at a
// time and nothing ever lowered it, so after a few minutes of scrolling the chat
// held thousands of mounted rows — with their markdown, highlighting and tool
// blocks — until the tab was switched. Returning to the bottom is the one moment
// where dropping the excess is invisible: the rows being unmounted are far above
// the viewport, and the view is pinned to an end that does not move. Anywhere
// else it would yank the reader, which is exactly the bug the anchor logic in
// useChatScrollPin exists to prevent.
//
// The delay is not cosmetic: `chatAtBottom` flips true the instant a snap lands,
// including the snaps a streaming burst fires, and re-rendering the window on
// each of those would be worse than the leak.
const CAP_SHRINK_DELAY_MS = 3000
// Pure SAFETY fallback: only drop "Loading conversation…" if replay-complete
// never arrives (host stall / a session that didn't re-emit). Real sessions
// clear it the instant their first entry lands (the replay sends current-dialog
// FIRST and is now backpressure-paced so that batch arrives fast), so this timer
// should almost never fire. It was 8s, which on a big session could elapse
// BEFORE the first batch and flash the "empty session" placeholder mid-replay
// (the same premature-drop the console overlay had) — give it real headroom.
const REPLAY_WATCHDOG_MS = 20_000
// An older page whose reply does not come within this long is given up: the
// lock is released and the same cursor is asked for again (by the next approach
// to the top, or at once when the page was asked for to fill the viewport).
const OLDER_PAGE_TIMEOUT_MS = 15_000

export function JsonlViewer(): JSX.Element {
  const renderStart = performance.now()
  const drawnRowsRef = useRef(0)
  const bridge = useBridge()
  const currentTabId = activeTabId.value
  const [renderCap, setRenderCap] = useState(INITIAL_RENDER_CAP)
  // Per-entry vnode cache keyed by uuid/message.id. The #1 freeze cause on a
  // huge session is that every stream frame reassigns `currentEntries` (a fresh
  // array ref), which re-runs the render below and rebuilds the vnode of EVERY
  // shown entry (markdown + highlight + tool blocks) ~30×/sec — even though only
  // the live streaming tail actually changed. Reusing the SAME vnode object for
  // an unchanged committed entry makes Preact bail out of diffing that subtree,
  // so a stream frame only rebuilds the live tail, not all ~150 shown rows.
  // Invalidated wholesale on tab switch (Preact mutates vnodes on diff, so a
  // vnode mounted then unmounted by a switch can't be safely re-used across the
  // remount); per-entry on immutable row replacement or tool-result/flag changes.
  // A cached `null` remembers that a committed row draws nothing, so the
  // drawable window (render-window.ts) can skip it without re-rendering.
  const vnodeCacheRef = useRef(new Map<string, { entry: JsonlEntryData; vnode: JSX.Element | null; ver: string }>())
  // The step folds of the last render, reused while their steps are unchanged.
  const foldsRef = useRef<{
    visible?: JsonlEntryData[]
    hideSys?: boolean
    working?: boolean
    toolResults?: unknown
    seen?: Set<string>
    index?: unknown
    shown: JsonlEntryData[]
    rows: JsonlEntryData[]
    folds: Map<string, TurnStepsEntry>
  }>({ shown: [], rows: [], folds: new Map() })
  // Tab whose JSONL is still replaying (no entries yet). Lets us show a
  // "Loading conversation…" cue instead of the "empty session" placeholder —
  // a large session's replay otherwise looks identical to a brand-new session.
  const [replayingTab, setReplayingTab] = useState<string | null>(currentTabId)
  // Seconds the load-cover has been up. Drives the phase timeline it shows after
  // a few seconds — and it must keep ticking, since a frozen "stuck for 12s"
  // reads as a frozen app rather than as a live measurement.
  const [coverSecs, setCoverSecs] = useState(0)

  const currentEntries = currentTabId ? (jsonlEntriesByTab.value.get(currentTabId) ?? []) : []

  // Infinite scroll-up: `hiddenCountRef` (set during render) = how many older
  // entries are windowed off; `loadingMoreRef` is a one-shot lock so a burst of
  // scroll events can't double-grow the window before the render commits.
  // Viewport stability on prepend is left to the browser's native CSS scroll
  // anchoring (overflow-anchor:auto, on by default) — a manual scrollHeight-delta
  // fights it AND mis-measures, because newly-mounted off-screen rows report
  // content-visibility's 80px placeholder height until they scroll into view.
  const hiddenCountRef = useRef(0)
  const loadingMoreRef = useRef(false)
  // Scroll-up beyond the held window: a fetch of the preceding disk page is in
  // flight (olderLoading), or the start of the transcript has been reached
  // (reachedStart) so there is nothing more to ask for. Per active tab; reset on
  // switch below.
  const olderLoadingRef = useRef(false)
  const reachedStartRef = useRef(false)
  const pageCursorRef = useRef<number | null>(null)
  const pendingPageRef = useRef<{
    tab: string
    segment: string | null
    generation: number
    before: number
    fill: boolean
  } | null>(null)
  // Bumped when an older-page request expires, so the viewport-fill check runs
  // again (a scroll-up asks again by itself on the next approach to the top).
  const [pageRetry, setPageRetry] = useState(0)
  const pageTimerRef = useRef<number | undefined>(undefined)
  const requestOlderPage = useCallback(
    (page: NonNullable<typeof pendingPageRef.current>) => {
      olderLoadingRef.current = true
      pendingPageRef.current = page
      window.clearTimeout(pageTimerRef.current)
      pageTimerRef.current = window.setTimeout(() => {
        if (pendingPageRef.current !== page) return
        olderLoadingRef.current = false
        pendingPageRef.current = null
        setPageRetry((n) => n + 1)
      }, OLDER_PAGE_TIMEOUT_MS)
      bridge.loadOlderPage(page.tab, page.before, OLDER_PAGE)
    },
    [bridge],
  )
  useEffect(() => () => window.clearTimeout(pageTimerRef.current), [])
  const segment = currentTabId ? archivedViewTs(currentTabId) : null
  // A transcript replaced in the same tab (compact → new file, reseed) is a new
  // history: its paging starts over, even when the previous one had already
  // reached its start (a short old generation left the new one cut at a page).
  const generation = currentTabId ? getJsonlGeneration(currentTabId) : 0
  useEffect(() => {
    pageCursorRef.current = null
    pendingPageRef.current = null
    olderLoadingRef.current = false
    reachedStartRef.current = false
  }, [currentTabId, segment, generation])

  // `fill`: asked for by the viewport-fill effect below, not by a scroll-up.
  const onNearTop = useCallback(
    (fill = false) => {
      if (loadingMoreRef.current || olderLoadingRef.current) return
      // First mount more of the rows already HELD (cheap — no fetch).
      if (hiddenCountRef.current > 0) {
        loadingMoreRef.current = true
        setRenderCap((c) => c + RENDER_CAP_STEP)
        return
      }
      // The whole held window is on screen — pull the PRECEDING page from the disk
      // mirror (the windowed store grows upward on demand instead of holding the
      // entire marathon transcript, which is what drove the renderer to OOM).
      if (reachedStartRef.current || !currentTabId) return
      const store = jsonlEntriesByTab.value.get(currentTabId) ?? []
      // Don't grow the store past the scroll-up ceiling (would re-OOM — the trim
      // only fires at the bottom). Stop asking for older pages here.
      if (store.length >= SCROLL_UP_MAX) {
        reachedStartRef.current = true
        return
      }
      const oldestPos = pageCursorRef.current ?? (store[0] as { _pos?: number } | undefined)?._pos
      if (typeof oldestPos !== 'number' || oldestPos <= 0) {
        reachedStartRef.current = true
        return
      }
      requestOlderPage({
        tab: currentTabId,
        segment: archivedViewTs(currentTabId) ?? null,
        generation: getJsonlGeneration(currentTabId),
        before: oldestPos,
        fill,
      })
    },
    [currentTabId, requestOlderPage],
  )

  // The older page requested above. Prepend it and grow the DOM window to show
  // it; an empty page means the start of the transcript was reached.
  useEffect(() => {
    const unsub = bridge.onOlderPage(
      (
        tabId: string,
        p: {
          records: any[]
          fromTs?: string
          beforePos?: number
          nextPos?: number
          unavailable?: boolean
        },
      ) => {
        if (tabId !== activeTabId.value) return
        const pending = pendingPageRef.current
        if (!pending || pending.tab !== tabId || pending.segment !== (archivedViewTs(tabId) ?? null)) return
        // A late page of the transcript this tab held before its replacement.
        if (pending.generation !== getJsonlGeneration(tabId)) return
        if (
          p.beforePos !== undefined &&
          (p.beforePos !== pending.before || (p.fromTs ?? '') !== (pending.segment ?? ''))
        )
          return
        olderLoadingRef.current = false
        pendingPageRef.current = null
        window.clearTimeout(pageTimerRef.current)
        // If the reader scrolled back to the bottom while this was in flight, don't
        // prepend rows they're no longer looking at (and don't grow the cap the
        // bottom-trim is about to shrink) — the request is stale.
        // …unless the page was asked for to FILL a window shorter than the
        // viewport, which is always "at the bottom" (see fill-viewport.ts).
        if (olderPageIsStale(chatAtBottom.peek(), pending.fill)) return
        // Not served (offline, not held locally): the history goes on; the next
        // approach to the top asks for the same page again.
        if (p.unavailable) return
        pageCursorRef.current = p.nextPos ?? null
        // A page that adds nothing — empty, or every row already held — is not the
        // start of history while the cursor still moves: keep walking back, or the
        // window would stop growing with history left above it.
        const added = !!p?.records && p.records.length > 0 && prependJsonlEntries(tabId, p.records)
        if (added) {
          setRenderCap((c) => c + p.records.length)
          return
        }
        reachedStartRef.current = olderPageOutcome(p, pending.before) === 'start'
        if (!reachedStartRef.current) requestOlderPage({ ...pending, before: p.nextPos! })
      },
    )
    return unsub
  }, [])

  // Cap the resident store. Only at the bottom, so the trimmed (oldest) rows are
  // far above the viewport; slack keeps it from trimming — and re-running the
  // render model — on every single live append. Scroll-up brings the older pages
  // back from disk, so reachedStart is cleared: there is history above again.
  const atBottomForTrim = chatAtBottom.value
  useEffect(() => {
    if (!currentTabId || !atBottomForTrim) return
    if (currentEntries.length > STORE_WINDOW + STORE_SLACK) {
      if (trimTabToWindow(currentTabId, STORE_WINDOW)) reachedStartRef.current = false
    }
  }, [currentTabId, atBottomForTrim, currentEntries.length])

  // An archived view of the first segment has an EMPTY start timestamp, so
  // 'archived or not' is part of the key, not implied by it.
  const shownSegment =
    (segment == null ? 'live' : 'archived:' + segment) +
    '|' +
    ((currentTabId && activeSegmentTsByTab.value.get(currentTabId)) || '')
  const { containerRef } = useChatScrollPin(currentTabId ?? undefined, currentEntries, onNearTop, shownSegment)
  // The page's own timeline of this render: build + commit, markdown, layout.
  useLayoutEffect(() => {
    renderCommitted(renderStart, () => void containerRef.current?.scrollHeight, drawnRowsRef.current)
    if (drawnRowsRef.current > 0) firstScreenShown()
  })

  // Give the window back once the reader is at the bottom again. See
  // CAP_SHRINK_DELAY_MS for why this is the only safe moment and why it waits.
  const atBottom = chatAtBottom.value
  useEffect(() => {
    if (
      !shouldShrinkWindow({
        atBottom,
        cap: renderCap,
        initialCap: INITIAL_RENDER_CAP,
        loadingMore: loadingMoreRef.current,
      })
    )
      return
    const t = setTimeout(() => {
      // Re-check rather than trust the 3s-old snapshot: the reader may have
      // scrolled back up, or a scroll-up load may have started, in the meantime.
      if (
        !shouldShrinkWindow({
          atBottom: chatAtBottom.peek(),
          cap: renderCap,
          initialCap: INITIAL_RENDER_CAP,
          loadingMore: loadingMoreRef.current,
        })
      )
        return
      setRenderCap(INITIAL_RENDER_CAP)
    }, CAP_SHRINK_DELAY_MS)
    return () => {
      clearTimeout(t)
    }
  }, [atBottom, renderCap])

  // Release the load lock once the enlarged window has rendered.
  useEffect(() => {
    loadingMoreRef.current = false
  }, [renderCap])

  useEffect(() => {
    if (!currentTabId) return
    chatOpened()
    // Fresh window when switching sessions — one that reaches back to the row
    // the reader left this tab on, so the scroll pin can put it back in place.
    const saved = tabScrollMemory.get(currentTabId)
    setRenderCap(
      saved && !saved.atBottom && saved.anchor
        ? anchorWindowCap(jsonlEntriesByTab.peek().get(currentTabId) ?? [], saved.anchor.key, INITIAL_RENDER_CAP)
        : INITIAL_RENDER_CAP,
    )
    vnodeCacheRef.current.clear() // different session → cached vnodes are stale
    loadingMoreRef.current = false // drop any in-flight scroll-up load from the old tab
    olderLoadingRef.current = false // …and any in-flight older-page fetch
    reachedStartRef.current = false // re-evaluate whether older pages exist for THIS tab
    pageCursorRef.current = null
    pendingPageRef.current = null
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

  useEffect(() => {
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
    if (replayDoneTabs.current.has(currentTabId)) {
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
  useEffect(() => {
    if (!bound) return
    try {
      bridge.reportBoundTab?.(bound)
    } catch {
      /* older host without the channel */
    }
  }, [bound])

  // Watchdog: never leave "Loading conversation…" spinning forever if a
  // replay-complete status never arrives (host stall / empty session that
  // didn't re-emit). After a grace period, fall back to the empty placeholder.
  useEffect(() => {
    if (replayingTab !== currentTabId || currentEntries.length > 0) return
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
  }, [replayingTab, currentTabId, currentEntries.length])

  // Expose entries for input history (lazy seed)
  if (currentTabId && currentEntries.length > 0) {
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
  const {
    toolResults,
    visibleMerged: committedVisible,
    ver: committedVer,
  } = getRenderModel(currentTabId ?? '', currentEntries, segs, segIdx, structureVersion)

  const pending = currentTabId ? (submissions.value.get(currentTabId) ?? []) : []
  const pendingRows = segIdx >= segs.length - 1 ? pendingSubmissionRows(currentEntries, pending) : []
  const visibleMerged = mergeSubmissionRows(committedVisible, pendingRows)
  const hideSys = hideSystemLines.value
  // Display-only filter: store, counters, exports, and history stay untouched.
  // A turn's intermediate steps take one foldable row (turn-steps.ts). Both
  // passes rerun only when their inputs change, not on every stream frame.
  const working = currentTabId ? (tabWorking.value.get(currentTabId) ?? false) : false
  const memo = foldsRef.current
  const boundary = turnBoundaryContext(currentTabId)
  if (
    memo.visible !== visibleMerged || memo.hideSys !== hideSys || memo.working !== working ||
    memo.toolResults !== toolResults || memo.seen !== boundary.seen || memo.index !== boundary.index
  ) {
    const shown = hideSys ? visibleMerged.filter((e) => !isHideableSystemLine(e)) : visibleMerged
    const folded = foldTurnSteps(shown, {
      working, toolResults, previous: memo.folds, known: boundary.known, turnStartAt: boundary.turnStartAt,
    })
    foldsRef.current = {
      visible: visibleMerged, hideSys, working, toolResults, seen: boundary.seen, index: boundary.index,
      shown, rows: folded.rows, folds: folded.folds,
    }
    setShownFolds((uuid) => foldHolding(folded.folds, uuid))
  }
  const shownEntries = foldsRef.current.shown
  const displayedEntries = foldsRef.current.rows
  const ver = `${committedVer}:${pending.map((item) => `${item.id}:${item.state}:${item.uuid ?? ''}`).join(',')}`

  const replayPct = currentTabId ? replayProgressByTab.value.get(currentTabId) : undefined
  // ONE loading rule: the cover shows only when there is NOTHING to paint.
  // Content — the retained per-session store or the disk mirror's tail — always
  // wins; the network replay then tops it up silently (the store dedups on
  // uuid/_ord), so an already-painted conversation is never hidden behind a
  // loader again. The old behaviour covered the whole panel for the entire
  // replay to hide a mis-ordered mirror tail; readTail is timestamp-ordered now,
  // so the tail it paints IS the real end of the chat.
  const mcpUp = mcpLoading.value
  const loadFailure = currentTabId ? tabLoadFailures.value.get(currentTabId) : undefined
  const unknownTab = loadFailure === UNKNOWN_TAB_REASON
  const historyOffline = loadFailure === OFFLINE_HISTORY_REASON
  const loadKind = unknownTab ? 'unknown-tab' : historyOffline ? 'offline' : 'failed'
  const retryLoad = (): void => {
    if (!currentTabId) return
    // A tab the host does not hold cannot load on retry: close it, which the
    // host confirms with tab:closed and every view drops the row.
    if (unknownTab) {
      bridge.closeTab(currentTabId)
      return
    }
    clearTabLoad(currentTabId)
    setReplayingTab(currentTabId)
    if (historyOffline) {
      // Asking the host again would get the same answer: the history only
      // comes over a connection. Connect the chat the way typing does — a
      // restored (dormant) chat attaches to its conversation; any other
      // offline chat reconnects. Its replay then fills the view.
      const tab = tabs.peek().find((t) => t.id === currentTabId)
      if (tab?.dormant) bridge.warmSession(currentTabId)
      else bridge.reconnectTab(currentTabId)
      return
    }
    bridge.requestJsonlReplay(currentTabId)
  }
  const loadingUnderway = replayPct !== undefined || replayingTab === currentTabId
  const showCover = loadingUnderway && currentEntries.length === 0 && pendingRows.length === 0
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
      // Toggling system lines off can shrink content to fit the viewport without firing a scroll event.
      if (host.scrollHeight - host.scrollTop - host.clientHeight <= 1 && !chatAtBottom.peek()) {
        ;(window as any).__scrollChatToBottom?.()
      }
      if (viewportUnfilled(host.scrollHeight, host.clientHeight, NEAR_TOP_PX)) onNearTop(true)
    })
    return () => {
      cancelAnimationFrame(raf)
    }
  }, [currentTabId, segment, currentEntries, renderCap, loadingUnderway, hideSys, onNearTop, pageRetry])

  useEffect(() => {
    if (!showCover) {
      setCoverSecs(0)
      return
    }
    const id = window.setInterval(() => setCoverSecs((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [showCover, currentTabId])

  // Read the tick so a new mark re-renders the timeline below.
  openTimelineTick.value
  const openLine = formatOpenTimeline(currentTabId)
  const waitingOn = lastOpenPhase(currentTabId)
  const stalledSecs = Math.round(stalledForMs(currentTabId) / 1000)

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
      <div ref={containerRef} class={styles.container}>
        {showCover ? (
          // The single loading state: shown only while the store is EMPTY. The
          // instant anything paints — mirror tail (ts-ordered, so it is the real
          // end of the chat) or the first replay batch — the cover yields to
          // content and the rest of the history tops up silently behind it.
          <div class={styles.empty}>
            <LoadingCue
              title="Loading conversation…"
              pct={replayPct}
              sub={
                mcpUp
                  ? 'Connecting MCP servers and replaying this session'
                  : "Replaying this session's messages and tool calls"
              }
            >
              {/* After a few seconds the spinner alone is no longer information: it
                looks the same whether MCP took 40s, the replay never reported
                completion, or the view never bound. Show the phase timeline and
                which phase we are still waiting to leave, so a screenshot of the
                hang is a diagnosis and nobody needs devtools to report it. */}
              {coverSecs >= 3 && (
                <div style="margin-top:12px;max-width:420px;text-align:center">
                  <div style="color:var(--text-disabled);font-size:var(--fs-code);font-family:var(--font-mono,monospace);line-height:1.6;word-break:break-word">
                    {openLine}
                  </div>
                  <div style="color:var(--text-muted);font-size:var(--fs-xs);margin-top:4px">
                    waiting on <b>{waitingOn}</b> for {stalledSecs}s
                  </div>
                </div>
              )}
            </LoadingCue>
          </div>
        ) : loadFailure && currentEntries.length === 0 && pendingRows.length === 0 ? (
          <HistoryLoadFailure reason={loadFailure} kind={loadKind} onAction={retryLoad} />
        ) : currentEntries.length === 0 && pendingRows.length === 0 ? (
          <div class={styles.empty}>
            <i class="fas fa-comments" style="font-size:32px;color:var(--text-disabled)" />
            <span style="color:var(--text-muted);font-size: var(--fs-md);font-weight:500">Session Log</span>
            <span style="color:var(--text-disabled);font-size:var(--fs-xs);text-align:center;max-width:240px;line-height:1.5">
              Messages and tool calls will appear here as the conversation flows
            </span>
          </div>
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

            // Per-entry vnode cache (see vnodeCacheRef). A committed row's rendered
            // output changes when its immutable entry changes (including older-page
            // fusion under the same UUID), or when tool results/flags change.
            const cache = vnodeCacheRef.current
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
              if (cacheable && cacheKey != null) {
                usedCacheKeys.add(cacheKey)
                const hit = cache.get(cacheKey)
                if (hit && hit.entry === e && hit.ver === ver) return hit.vnode
                const rendered = JsonlEntry({ entry: e, toolResults })
                cache.set(cacheKey, { entry: e, vnode: rendered, ver })
                return rendered
              }
              return JsonlEntry({ entry: e, toolResults })
            }
            const win = selectDrawableWindow(displayedEntries, renderCap, renderRow)
            const hiddenCount = win.start
            hiddenCountRef.current = hiddenCount // for the scroll-up auto-loader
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
              renderCap,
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
                    key={`asst-run-${run[0]?.entry.message?.id ?? run[0]?.entry.uuid ?? (run[0]?.entry as { _ord?: number })?._ord ?? `i${runStart}`}`}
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
                          key={rp.entry.message?.id ?? rp.entry.uuid ?? (rp.entry as { _ord?: number })._ord ?? ri}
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
                  <div key={p.entry.uuid ?? (p.entry as { _ord?: number })._ord ?? i} class={wrapCls} data-row-key={rowKey(p.entry) ?? undefined}>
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
              const hiddenSystemCount = hideSys ? visibleMerged.length - shownEntries.length : 0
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
        {currentTabId && compactingTabs.value.has(currentTabId) && (
          // The CLI TUI shows only this while it summarizes; the summary text
          // itself arrives as the compact boundary and summary row afterwards.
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
