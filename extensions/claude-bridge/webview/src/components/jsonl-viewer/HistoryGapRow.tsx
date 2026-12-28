//! A mounted break in the timeline reads one page at a time, from the side its
//! reader comes from. Failure stays local to this row, leaving the rest of the
//! conversation usable.
import { useEffect, useRef, useState } from 'preact/hooks'
import { batch } from '@preact/signals'
import { useBridge } from '../../hooks/useBridge'
import { advanceGap, currentGap, passGap, type HistoryGap } from '../../signals/history-gaps'
import { archivedRange, getJsonlGeneration, prependJsonlEntries } from '../../signals/jsonl'
import { heldRows, showRows } from '../../signals/jsonl-store'
import type { JsonlEntryData } from '../../types/jsonl'
import { activeTabId, tabs } from '../../signals/tabs'
import { LoadingCue } from '../common/LoadingCue'
import { Button } from '../ui/Button'
import { markdownOf, prepareMarkdown } from './first-rows'
import { MOUNT_LIMIT } from './history-window'
import { olderPageRequest } from './older-page-request'
import styles from './JsonlViewer.module.css'

/** A page is asked for by its end. For the records that follow a held one that end is
 *  a guess: so far into the transcript, and farther when nothing of the chat is there.
 *  Mostly it is one page of the server: a reader who scrolls fast waits for one answer. */
const STEP_BYTES = 128 * 1024

/** The reader is above the break, or has come to it from there: he reads on from its upper side. */
function readsFromAbove(row: HTMLElement | null, before: boolean): boolean {
  const host = row?.closest('.chat-panel')
  if (!row || !host) return false
  const { top, bottom } = row.getBoundingClientRect()
  const edge = host.getBoundingClientRect().top + 1
  return top > edge || (before && bottom > edge)
}

export function HistoryGapRow({ gap }: { gap: HistoryGap }) {
  const bridge = useBridge()
  const [failed, setFailed] = useState<HistoryGap | null>(null)
  const row = useRef<HTMLDivElement>(null)
  const fromAbove = useRef(false)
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
    let request: ReturnType<typeof olderPageRequest> | undefined
    const ask = (end: number, received: (records: JsonlEntryData[], start: number) => void) => {
      request = olderPageRequest(bridge, {
        tab, before: end, current, failed: fail,
        received({ records, nextPos }) {
          if (nextPos === undefined) return fail()
          received(records.filter(row => row._pos >= lower && row._pos < before), nextPos)
        },
      })
      request.send()
    }
    /** Draws the rows next to the reader without a pause, then lets `move` shorten the break. */
    const show = (fresh: JsonlEntryData[], nearEnd: number, move: () => void) => {
      cancelPreparation = prepareMarkdown(markdownOf(tab, fresh, MOUNT_LIMIT, nearEnd), () => {
        if (!current()) return
        batch(() => {
          // Even a page with nothing drawable can close or shorten the break.
          if (!prependJsonlEntries(tab, fresh)) showRows(tab, heldRows(tab).slice())
          move()
        })
      })
    }
    const readUp = () => ask(before, (fresh, start) => show(fresh, fresh.length, () => advanceGap(gap, start)))
    const readDown = (step: number) => {
      const end = Math.min(before, lower + step)
      let fresh: JsonlEntryData[] = []
      const take = (records: JsonlEntryData[], start: number) => {
        fresh = [...records, ...fresh]
        if (start > lower) return ask(start, take)
        const last = fresh.at(-1)
        if (!last && end < before) return readDown(step * 4)
        const to = end < before ? (last?._posEnd ?? last!._pos! + 1) : before
        show(fresh, Math.min(fresh.length, MOUNT_LIMIT), () => {
          // An answer of several records is one held row at the place of its first.
          const held = heldRows(tab).filter(row => row._pos !== undefined && row._pos < to).at(-1)
          passGap(gap, held?._pos ?? gap.after, to)
        })
      }
      ask(end, take)
    }
    // Yield before each request, even with a synchronous local mirror.
    const frame = requestAnimationFrame(() => {
      fromAbove.current = readsFromAbove(row.current, fromAbove.current)
      if (fromAbove.current) readDown(STEP_BYTES)
      else readUp()
    })
    return () => {
      cancelAnimationFrame(frame)
      request?.cancel()
      cancelPreparation?.()
    }
  }, [gap, failed, generation])

  const retry = failed === gap
  return (
    <div ref={row} class={styles.gap} role={retry ? 'alert' : 'status'}>
      <div class={styles.empty + ' ' + styles.gapCue}>
        {retry ? (
          <>
            <i class="fas fa-triangle-exclamation" aria-hidden="true" />
            <span>Missing messages could not be loaded.</span>
            <Button variant="secondary" icon="fa-rotate" onClick={() => setFailed(null)}>Retry</Button>
          </>
        ) : <LoadingCue compact title="Loading missing messages…" />}
      </div>
    </div>
  )
}
