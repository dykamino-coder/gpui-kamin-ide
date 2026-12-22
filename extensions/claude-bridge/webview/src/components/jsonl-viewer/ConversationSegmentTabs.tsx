import type { JSX } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { displaySegments, activeSegmentTsByTab, type DisplaySegment } from '../../signals/compact-segments'
import { archivedViewTs } from '../../signals/jsonl'
import { activeTabId } from '../../signals/tabs'
import { replayProgressByTab } from '../../signals/replay-progress'
import { clearTabLoad, STALLED_REASON, tabLoadFailures } from '../../signals/tab-load'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { useBridge } from '../../hooks/useBridge'
import { openDisplaySegment, retrySegmentNav } from '../../lib/open-segment'
import { segmentNavByTab } from '../../signals/segment-nav'
import { Button } from '../ui/Button'

import { readingSegment } from './history-window'
import styles from './SegmentRail.module.css'

export function ConversationSegmentTabs(): JSX.Element | null {
  const bridge = useBridge()
  const segs = displaySegments.value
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
  useLayoutEffect(() => {
    const host = rail.current
    const active = host?.querySelector<HTMLElement>('[aria-current="true"]')
    if (!host || !active) return
    if (
      active.offsetTop < host.scrollTop ||
      active.offsetTop + active.offsetHeight > host.scrollTop + host.clientHeight
    )
      host.scrollTop = active.offsetTop - host.clientHeight / 2
  }, [selected?.key, replaying, tabId, segs.length])
  if (!tabId || replaying) return null
  const nav = segmentNavByTab.value.get(tabId)
  const stalled = tabLoadFailures.value.get(tabId) === STALLED_REASON && !!jsonlEntriesByTab.value.get(tabId)?.length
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
  const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <nav ref={rail} class={styles.rail + ' conv-seg-strip'} aria-label="Conversation history">
      {segs.map((seg, index) => {
        const label = segmentLabel(seg, index, segs, dates)
        return (
          <button
            key={seg.key}
            type="button"
            data-seg-key={seg.key}
            data-tooltip={label}
            aria-label={label}
            aria-current={selected === seg ? 'true' : undefined}
            onClick={() => {
              readingSegment.value = null
              openDisplaySegment(bridge, seg, segs.length)
              if (seg.isLatest)
                requestAnimationFrame(() => {
                  if (activeTabId.peek() === tabId) (window as any).__scrollChatToBottom?.()
                })
            }}
          >
            <span />
          </button>
        )
      })}
    </nav>
  )
}

function segmentLabel(seg: DisplaySegment, index: number, all: DisplaySegment[], dates: Intl.DateTimeFormat): string {
  const start = seg.resident ? all[index - 1]?.ts : seg.fromTs
  const time = start || seg.toTs || seg.ts
  const date = time ? new Date(time) : null
  const title = seg.isLatest ? 'Current' : index === 0 ? 'Original' : 'Conversation ' + (index + 1)
  if (!date || !Number.isFinite(date.getTime())) return title
  return title + (start ? ' · from ' : ' · until ') + dates.format(date)
}
