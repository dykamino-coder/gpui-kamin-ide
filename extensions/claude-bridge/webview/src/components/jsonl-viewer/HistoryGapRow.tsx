//! Only a mounted break in the timeline asks for a page. A lost request
//! leaves a retry here, independent of scrolling above the resident window.
import { useEffect, useState } from 'preact/hooks'
import { batch } from '@preact/signals'
import { matchesRange } from '@kamin/bridge-contracts/history-range'
import { useBridge } from '../../hooks/useBridge'
import { advanceGap, currentGap, type HistoryGap } from '../../signals/history-gaps'
import { archivedRange, getJsonlGeneration, prependJsonlEntries } from '../../signals/jsonl'
import { heldRows, showRows } from '../../signals/jsonl-store'
import { activeTabId } from '../../signals/tabs'
import { markdownOf, prepareMarkdown } from './first-rows'
import { MOUNT_LIMIT } from './history-window'
import { OLDER_PAGE, OLDER_PAGE_TIMEOUT_MS } from './useOlderPages'

export function HistoryGapRow({ gap }: { gap: HistoryGap }) {
  const bridge = useBridge()
  const [failed, setFailed] = useState<HistoryGap | null>(null)
  const { tab, before, lower } = gap
  const generation = getJsonlGeneration(tab)

  useEffect(() => {
    if (failed === gap) return
    let waiting = false
    let timer: number | undefined
    let cancelPreparation: (() => void) | undefined
    const current = () => activeTabId.peek() === tab && !archivedRange(tab) &&
      generation === getJsonlGeneration(tab) && currentGap(gap)
    const fail = () => {
      waiting = false
      setFailed(gap)
    }
    const stop = bridge.onOlderPage((id, page) => {
      if (!waiting || id !== tab || page.beforePos !== before || !matchesRange(undefined, page) || !current()) return
      window.clearTimeout(timer)
      waiting = false
      // A mirror may have records but no nextPos. An unavailable or stalled
      // page proves nothing about the missing range.
      const { records } = page
      const next = page.nextPos ?? records[0]?._pos
      if (page.unavailable || !Number.isSafeInteger(next) || next < 0 || next >= before) return fail()
      const fresh = records.filter(row => row._pos >= lower && row._pos < before)
      const texts = markdownOf(tab, fresh, MOUNT_LIMIT, Math.min(fresh.length, MOUNT_LIMIT))
      cancelPreparation = prepareMarkdown(texts, () => {
        if (!current()) return
        batch(() => {
          advanceGap(gap, next)
          // Even a page with nothing drawable can close or shorten the break.
          if (!prependJsonlEntries(tab, fresh)) showRows(tab, heldRows(tab).slice())
        })
      })
    })
    // Yield before each request, even with a synchronous local mirror.
    const frame = requestAnimationFrame(() => {
      if (!current()) return
      waiting = true
      timer = window.setTimeout(fail, OLDER_PAGE_TIMEOUT_MS)
      bridge.loadOlderPage(tab, before, OLDER_PAGE)
    })
    return () => {
      waiting = false
      cancelPreparation?.()
      stop()
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
    }
  }, [gap, failed, generation])

  return failed === gap
    ? <button type="button" onClick={() => setFailed(null)}>Retry loading missing messages</button>
    : <div role="status">Loading missing messages…</div>
}
