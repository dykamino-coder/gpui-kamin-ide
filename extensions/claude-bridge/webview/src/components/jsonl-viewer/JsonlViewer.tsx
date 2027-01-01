import { canShowTurnActivity } from '../../signals/turn-activity'
import type { JSX } from 'preact'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'preact/hooks'
import { useBridge } from '../../hooks/useBridge'
import { useLongWait } from '../../lib/wait-clock'
import { renderCommitted } from '../../lib/chat-perf'
import { firstScreenShown } from '../../lib/first-screen'
import { activeSegmentIdx, activeSegmentTsByTab, compactSegments } from '../../signals/compact-segments'
import { compactingTabs } from '../../signals/compaction'
import { generatingImages } from '../../signals/image-generation'
import { archivedRange, getJsonlGeneration, getJsonlStructureVersion, getJsonlEntries } from '../../signals/jsonl'
import { replayProgressByTab } from '../../signals/replay-progress'
import { segmentNavByTab } from '../../signals/segment-nav'
import { submissions } from '../../signals/submissions'
import { activeResumeMissing, activeTabId, tabs } from '../../signals/tabs'
import { showSystemLines } from '../../signals/turn-steps'
import { chatAtBottom, tabWorking } from '../../signals/ui'
import { EmptyState } from '../ui/EmptyState'
import { archiveEdge, ArchiveEdge } from './archive-rows'
import { ArchivePages } from './ArchivePages'
import { chatRows, liveActivity } from './chat-rows'
import { CompactionProgress } from './CompactionProgress'
import { DeliveryAnnouncer } from './DeliveryAnnouncer'
import { getRenderModel } from '../../signals/render-models'
import { displayRows, type DisplayRows } from '@kamin/bridge-client/chat-view'
import { turnBoundaryContext } from './turn-boundary-context'
import { shortAbove } from './fill-viewport'
import { useFirstRows } from './first-rows'
import { historyLoad } from './history-load'
import { HistoryPageStatus } from './HistoryPageStatus'
import { HistoryLoadState } from './HistoryLoadState'
import { useHistoryProjection } from './history-projection'
import { useHistoryWindow } from './history-window'
import { ImageProgress } from './ImageProgress'
import { ChatRowCache } from './prepare-chat-window'
import { useReachedPlace } from './reach-place'
import { useRowWindow, useWindowOfTab } from './row-window'
import { useShrinkWindow } from './shrink-window'
import { useChatScrollPin } from './useChatScrollPin'
import { useFilledViewport } from './useFilledViewport'
import { useNearRows } from './useNearRows'
import { pageRange, useOlderPages } from './useOlderPages'
import { useRestingTail } from './useRestingTail'
import { askedHistories, copyComes, openingTabs } from '../../signals/tab-load'
import { FeedFrame, QuietWait, useOldFrame } from './open-frame'
import { railState } from './rail-groups'
import { useShownChat } from './useShownChat'
import { MissedRows } from './MissedRows'
import styles from './JsonlViewer.module.css'

// Rows are let go only after a sustained return to the bottom, where their removal is not seen.
const CAP_SHRINK_DELAY_MS = 3000
const NO_ROWS: ReturnType<typeof getJsonlEntries> = []

/** A history that takes longer no longer hides what the person has sent. */
const HISTORY_LATE_MS = 3_000

/** The chat: a sliding window of rows around the reading position. */
export function JsonlViewer(): JSX.Element {
  const renderStart = performance.now()
  const bridge = useBridge()
  const currentTabId = activeTabId.value
  const missing = activeResumeMissing.value
  const edge = useMemo(archiveEdge, [currentTabId])
  const openedAt = useMemo(() => Date.now(), [currentTabId])
  const rows = useRowWindow()
  // A mounted vnode links back to its siblings and their DOM. Cache the row's
  // render function instead; a stable draw prop lets Preact skip unchanged rows.
  const rowCacheRef = useRef(new ChatRowCache())
  const displayRef = useRef<DisplayRows | undefined>(undefined)
  // All closures of one render share what any of them uses, and an effect whose
  // inputs stay the same keeps the closures of an old render. So no closure of
  // this component may use a list of rows: it would hold the whole history the
  // reader once scrolled through (INC-2026-0177).
  const copyAwaited = !!currentTabId && copyComes(currentTabId, getJsonlEntries(currentTabId))
  const copyLate = useLongWait(copyAwaited && currentTabId, HISTORY_LATE_MS)
  const early = !!currentTabId && askedHistories.value.has(currentTabId) && getJsonlEntries(currentTabId).length > 0
  const answerLate = useLongWait(early && currentTabId, HISTORY_LATE_MS)
  const ahead = early && !answerLate
  const gathering = !!currentTabId && (openingTabs.value.has(currentTabId) || (copyAwaited && !copyLate))
  const segment = currentTabId ? archivedRange(currentTabId) : null
  const generation = currentTabId ? getJsonlGeneration(currentTabId) : 0
  const hasRows = !!currentTabId && !gathering && !ahead && getJsonlEntries(currentTabId).some((row) => row._pos !== undefined)
  const shownTab = useRef<string | null>(null)
  const placeAwaited = useReachedPlace({
    bridge, tab: currentTabId, hasRows, archived: !!segment, generation, onScreen: shownTab.current === currentTabId,
  })
  const placeLate = useLongWait(placeAwaited && (currentTabId ?? false), HISTORY_LATE_MS)
  const opening = gathering || (placeAwaited && !placeLate)
  const currentEntries = currentTabId && !opening && !ahead ? getJsonlEntries(currentTabId) : NO_ROWS
  const held = currentEntries.length
  // While the first rows are prepared behind the cover, the screen has none.
  const first = useFirstRows(currentTabId, held)
  const onScreen = first.preparing ? NO_ROWS : currentEntries
  const older = useOlderPages({ bridge, tab: currentTabId, segment, generation, window: rows })
  const { onNearTop } = older

  // Back at the bottom the cold pages go; useRestingTail bounds the live store.
  const atBottom = chatAtBottom.value
  useEffect(() => {
    if (currentTabId && atBottom) older.dropDeep()
  }, [currentTabId, atBottom])

  // The requested range changes before the host replies. Keep the old
  // reading anchor and wheel intent until the replacement actually lands.
  const navigation = currentTabId ? segmentNavByTab.value.get(currentTabId) : undefined
  const shownRange = navigation?.status === 'loading' ? navigation.previous : segment
  // An archived view of the first segment has an EMPTY start timestamp, so
  // 'archived or not' is part of the key, not implied by it.
  const shownSegment =
    (shownRange == null ? 'live' : 'archived:' + shownRange.fromTs + ':' + shownRange.toTs) +
    '|' +
    ((currentTabId && activeSegmentTsByTab.value.get(currentTabId)) || '')
  const { containerRef, reader } = useChatScrollPin(currentTabId ?? undefined, onScreen, onNearTop, shownSegment, older.drag)
  useRestingTail({
    tab: currentTabId, atBottom, held, drawn: rows.cap, delay: CAP_SHRINK_DELAY_MS, container: containerRef,
    busy: () => older.loading() || rows.growing.current,
    onRest: older.restart,
  })
  useNearRows(containerRef, styles.entryWrapper!)
  // The page's own timeline of this render: build + commit, markdown, layout.
  useLayoutEffect(() => {
    shownTab.current = rows.drawn.current > 0 ? currentTabId : null
    renderCommitted(renderStart, rows.drawn.current)
    if (rows.drawn.current > 0) firstScreenShown()
  })

  useShrinkWindow({ atBottom, cap: rows.cap, floor: rows.floor, loadingMore: rows.growing, delay: CAP_SHRINK_DELAY_MS, shrink: rows.setCap })
  // The enlarged window is on the screen: go on until the reader has room to scroll.
  useEffect(() => {
    rows.growing.current = false
    const host = containerRef.current?.closest('.chat-panel')
    if (host && !chatAtBottom.peek() && shortAbove(host.scrollTop, host.clientHeight)) onNearTop()
  }, [rows.cap])
  useWindowOfTab(rows, currentTabId, held > 0)
  useEffect(() => rowCacheRef.current.clear(), [currentTabId])
  const [replayingTab, setReplayingTab] = useShownChat(bridge, currentTabId, onScreen.length, !!missing, generation, rows.drawn, opening || first.preparing)

  // Keep live receipts and chain filtering scoped to their own segment.
  const segs = compactSegments.value
  const segIdx = activeSegmentIdx.value
  // A partial replay must not cache an empty model under the incoming
  // transcript's real version.
  const structureVersion = opening || ahead ? -1 : currentTabId ? getJsonlStructureVersion(currentTabId) : 0
  const model = getRenderModel(currentTabId ?? '', currentEntries, segs, segIdx, structureVersion)
  const receipts = currentTabId && segIdx >= segs.length - 1 ? submissions.value.get(currentTabId) : undefined
  const liveSegment = !!currentTabId && !segment && segIdx >= segs.length - 1
  const showActivity = liveSegment && canShowTurnActivity.value && !compactingTabs.value.has(currentTabId) && !generatingImages.value.has(currentTabId)
  const working = showActivity && !!tabWorking.value.get(currentTabId)
  const display = displayRows(
    model, currentEntries, receipts, working, { ...turnBoundaryContext(currentTabId), showSystemLines: showSystemLines.value }, displayRef.current,
  )
  displayRef.current = display
  const { hasPending, ver } = display
  const readingScope = atBottom ? null : JSON.stringify([currentTabId, generation, shownSegment])
  const timeline = useHistoryProjection(
    currentTabId ?? '', currentEntries, segs, segIdx, structureVersion, display, rows.cap, readingScope, shownRange?.toTs,
  )
  rows.projected.current = timeline.cap
  const viewport = useHistoryWindow(containerRef, reader, currentTabId ?? '', shownSegment, timeline.rows, timeline.cap, atBottom, !!older.status || !!older.deep)

  const replayPct = currentTabId ? replayProgressByTab.value.get(currentTabId) : undefined
  const load = historyLoad(bridge, currentTabId, setReplayingTab)
  const loadingUnderway = opening || replayPct !== undefined || replayingTab === currentTabId
  // A chat can end with hundreds of rows that draw nothing (a mode, a queue
  // operation), and one that opens can begin with them. It is not empty while
  // the others are still being read, or did not come.
  const unread = !missing && timeline.rows.length === 0 && (loadingUnderway || !!load.reason || older.above())
  // A receipt arriving between two frames belongs with the finished
  // history. It must not replace the old screen on its own. Neither may one
  // from before this chat was opened stand for a history still being read,
  // unless that history is late: the server may be out of reach.
  const late = useLongWait(hasPending && loadingUnderway && (currentTabId ?? ''), HISTORY_LATE_MS)
  const unsent = hasPending && (!loadingUnderway || late || !!missing || !!receipts?.some(item => Date.parse(item.timestamp) >= openedAt))
  const empty = opening || first.preparing || ((onScreen.length === 0 || unread) && !unsent)
  // ONE loading rule: the cover shows only when there is NOTHING to paint. Rows
  // held here or in the disk mirror always win, and the network replay tops them
  // up silently: a painted conversation is never hidden behind a loader again.
  const showCover = empty && !missing && !load.reason && (loadingUnderway || first.preparing || unread)
  first.note(showCover, timeline.rows, viewport)
  const hold = useOldFrame(currentTabId, !empty, showCover)
  // The controls switch immediately. Until the rows switch too, keep
  // their original width so the old answer does not rewrap for a frame.
  const railSpace = useRef(false)
  if (!hold) railSpace.current = railState.value === 'marks'
  const silentTopUpPct = !empty ? replayPct : undefined
  // A stuck cover is read from outside through the shell's wvjs probe.
  window.__coverDiag = {
    showCover,
    replayingTab,
    currentTabId,
    replayPct,
    entries: held,
    // peek(): diagnostics need no subscription. `.value` rendered the heaviest
    // component again on every write to `tabs` (a reconnect, a new title).
    tabs: tabs.peek().map((t) => t.id.slice(0, 8)),
  }
  useFilledViewport(containerRef, !!currentTabId && !loadingUnderway && onScreen.length > 0, onNearTop,
    [currentTabId, segment, currentEntries, rows.cap, older.retries])

  // Return the same keyed list while a send creates the first row.
  // Moving activity outside it would remount the status on handoff.
  let list: JSX.Element[] = []
  if (!empty) {
    const drawn = chatRows({
      tab: currentTabId, cache: rowCacheRef.current, model, timeline, viewport, ver, working, showActivity, held, renderCap: rows.cap,
      segments: segs.length, latestSegment: segs.length === 0 || segIdx === segs.length - 1,
    })
    list = drawn.out
    rows.hidden.current = drawn.hidden || Number(timeline.earlier)
    rows.drawn.current = drawn.drawn
  } else {
    rows.hidden.current = rows.drawn.current = 0 // not those of the chat before
    if (!missing && (showCover || (currentTabId && load.reason))) {
      list.push(<HistoryLoadState key={currentTabId ?? ''} tabId={currentTabId} pct={replayPct} reason={showCover ? undefined : load.reason} kind={load.kind} onAction={load.retry} />)
    } else if (!missing) list.push(<EmptyState key="empty" title="No messages yet." />)
    if (showActivity) list.push(liveActivity(currentTabId, model, timeline.endOf))
  }

  return (
    <>
      <DeliveryAnnouncer />
      {silentTopUpPct !== undefined && (
        // History still arrives behind rows that are on the screen. Anchored to
        // .chat-panel, not the scroller, so it does not scroll away.
        <div style="position:absolute;top:0;left:0;right:0;height:3px;z-index:6;pointer-events:none">
          <div
            style={`width:${String(silentTopUpPct)}%;height:100%;background:var(--accent-primary);opacity:.5;transition:width var(--transition-slow)`}
          />
        </div>
      )}
      <ArchiveEdge.Provider value={edge}>
        {hold && <QuietWait />}
        <div ref={containerRef} class={styles.container} inert={hold} data-rail-space={railSpace.current || undefined}>
          <FeedFrame hold={hold}>
            {older.status && rows.drawn.current > 0 && !rows.hidden.current && !older.deep && (
              <HistoryPageStatus {...older.status} older />
            )}
            {older.deep && (
              <ArchivePages resident={timeline.rows[0]} key={older.deep.before} tab={older.deep.tab} before={older.deep.before} range={pageRange(segment)} />
            )}
            {list}
            <ImageProgress tabId={currentTabId} />
            <CompactionProgress tabId={currentTabId} />
            <div aria-hidden="true" class={styles.tail} />
            {liveSegment && <MissedRows tabId={currentTabId} onRetry={(tab) => bridge.requestJsonlReplay(tab)} />}
          </FeedFrame>
        </div>
      </ArchiveEdge.Provider>
    </>
  )
}
