import type { JSX } from 'preact'
import { useCallback, useLayoutEffect, useRef } from 'preact/hooks'
import { activeSegmentTsByTab, type DisplaySegment } from '../../signals/compact-segments'
import { archivedViewTs } from '../../signals/jsonl'
import { activeTabId } from '../../signals/tabs'
import { replayProgressByTab } from '../../signals/replay-progress'
import { clearTabLoad, STALLED_REASON, tabLoadFailures } from '../../signals/tab-load'
import { getJsonlEntries } from '../../signals/jsonl'
import { useBridge } from '../../hooks/useBridge'
import { openDisplaySegment, retrySegmentNav } from '../../lib/open-segment'
import { segmentNavByTab } from '../../signals/segment-nav'
import { Button } from '../ui/Button'

import { readingSegment } from './history-window'
import { RAIL_GROUP, railGroupCount, railSegments, useRailGroups } from './rail-groups'
import { RailGroup, RailMarks } from './RailMarks'
import styles from './SegmentRail.module.css'

export function ConversationSegmentTabs(): JSX.Element | null {
  const bridge = useBridge()
  const segs = railSegments.value
  const tabId = activeTabId.value
  const rail = useRef<HTMLElement>(null)
  const end = readingSegment.value
  const archived = tabId ? archivedViewTs(tabId) : undefined
  const pin = tabId ? activeSegmentTsByTab.value.get(tabId) : undefined
  const viewed =
    end?.tab === tabId && end ? segs.find((s) => (s.resident ? (s.ts ?? '') : s.toTs) === end.toTs) : undefined
  const selected =
    viewed ??
    segs.find((s) => (archived !== undefined ? s.fromTs === archived : pin !== undefined ? s.ts === pin : s.isLatest))
  const replaying = tabId ? replayProgressByTab.value.get(tabId) != null : false
  const grouped = railGroupCount(segs.length) * RAIL_GROUP
  const at = selected ? segs.indexOf(selected) : -1
  const current = selected?.key ?? null
  const reading = at >= 0 && at < grouped ? segs[at - (at % RAIL_GROUP)]!.key : null
  const { isOpen, toggle } = useRailGroups(tabId, reading)
  useLayoutEffect(() => {
    if (rail.current) reveal(rail.current, '[aria-current="true"]')
  }, [current, replaying, tabId, segs.length])

  const onPick = useCallback(
    (seg: DisplaySegment) => {
      readingSegment.value = null
      openDisplaySegment(bridge, seg, segs.length)
      if (seg.isLatest)
        requestAnimationFrame(() => {
          if (activeTabId.peek() === tabId) window.__scrollChatToBottom?.()
        })
    },
    [bridge, segs.length, tabId],
  )
  if (!tabId || replaying) return null
  const nav = segmentNavByTab.value.get(tabId)
  const stalled = tabLoadFailures.value.get(tabId) === STALLED_REASON && !!getJsonlEntries(tabId).length
  if (stalled || nav?.status === 'failed') {
    return (
      <div class={styles.failure} role="alert">
        {stalled ? STALLED_REASON : nav?.status === 'failed' ? nav.reason : ''}
        <Button
          variant="secondary"
          icon="fa-rotate"
          onClick={() => {
            if (stalled) {
              clearTabLoad(tabId)
              bridge.reconnectTab(tabId)
            } else retrySegmentNav(bridge, tabId)
          }}
        >
          {stalled ? 'Reconnect' : 'Retry'}
        </Button>
      </div>
    )
  }
  if (segs.length < 2) return null
  const groups = []
  for (let first = 0; first < grouped; first += RAIL_GROUP) {
    const key = segs[first]!.key
    groups.push(
      <RailGroup
        key={key}
        segs={segs}
        first={first}
        current={key === reading ? current : null}
        onPick={onPick}
        open={isOpen(key)}
        onToggle={toggle}
      />,
    )
  }
  return (
    <nav ref={rail} class={styles.rail + ' conv-seg-strip'} aria-label="Conversation history">
      {groups}
      <RailMarks segs={segs} first={grouped} end={segs.length} current={reading ? null : current} onPick={onPick} />
    </nav>
  )
}

/** Scrolls the rail, never the chat, until the mark is in it. */
function reveal(rail: HTMLElement, mark: string): void {
  const box = rail.querySelector(mark)?.getBoundingClientRect()
  const view = rail.getBoundingClientRect()
  if (box && (box.top < view.top || box.bottom > view.bottom)) rail.scrollTop += box.top - view.top - rail.clientHeight / 2
}
