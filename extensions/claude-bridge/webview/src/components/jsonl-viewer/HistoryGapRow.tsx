//! A mounted break in the timeline reads one page at a time. Failure stays
//! local to this row, leaving the rest of the conversation usable.
import { useEffect, useState } from 'preact/hooks'
import { batch } from '@preact/signals'
import { useBridge } from '../../hooks/useBridge'
import { advanceGap, currentGap, type HistoryGap } from '../../signals/history-gaps'
import { archivedRange, getJsonlGeneration, prependJsonlEntries } from '../../signals/jsonl'
import { heldRows, showRows } from '../../signals/jsonl-store'
import { activeTabId, tabs } from '../../signals/tabs'
import { LoadingCue } from '../common/LoadingCue'
import { Button } from '../ui/Button'
import { markdownOf, prepareMarkdown } from './first-rows'
import { MOUNT_LIMIT } from './history-window'
import { olderPageRequest } from './older-page-request'
import styles from './JsonlViewer.module.css'

export function HistoryGapRow({ gap }: { gap: HistoryGap }) {
  const bridge = useBridge()
  const [failed, setFailed] = useState<HistoryGap | null>(null)
  const { tab, before, lower } = gap
  const generation = getJsonlGeneration(tab)
  // The host lost its server and found it again: no new snapshot comes then.
  const online = tabs.value.some(({ id, status }) => id === tab && status === 'connected')

  useEffect(() => { if (online) setFailed(null) }, [online])

  useEffect(() => {
    if (failed === gap) return
    let cancelPreparation: (() => void) | undefined
    const current = () => activeTabId.peek() === tab && !archivedRange(tab) &&
      generation === getJsonlGeneration(tab) && currentGap(gap)
    const fail = () => setFailed(gap)
    const request = olderPageRequest(bridge, {
      tab, before, current, failed: fail,
      received({ records, nextPos }) {
        if (nextPos === undefined) return fail()
        const fresh = records.filter(row => row._pos >= lower && row._pos < before)
        const texts = markdownOf(tab, fresh, MOUNT_LIMIT, Math.min(fresh.length, MOUNT_LIMIT))
        cancelPreparation = prepareMarkdown(texts, () => {
          if (!current()) return
          batch(() => {
            advanceGap(gap, nextPos)
            // Even a page with nothing drawable can close or shorten the break.
            if (!prependJsonlEntries(tab, fresh)) showRows(tab, heldRows(tab).slice())
          })
        })
      },
    })
    // Yield before each request, even with a synchronous local mirror.
    const frame = requestAnimationFrame(request.send)
    return () => {
      cancelAnimationFrame(frame)
      request.cancel()
      cancelPreparation?.()
    }
  }, [gap, failed, generation])

  const retry = failed === gap
  return (
    <div class={styles.empty + ' ' + styles.gap} role={retry ? 'alert' : 'status'}>
      {retry ? (
        <>
          <i class="fas fa-triangle-exclamation" aria-hidden="true" />
          <span>Missing messages could not be loaded.</span>
          <Button variant="secondary" icon="fa-rotate" onClick={() => setFailed(null)}>Retry</Button>
        </>
      ) : <LoadingCue compact title="Loading missing messages…" />}
    </div>
  )
}
