// A chat opens with its newest rows only. When its reader was further up, this
// reads the part of the transcript around that row. What lies between it and the
// newest rows stays a gap, which loads as the reader comes to it. Until that part
// is here the chat shows nothing: its end is not where the reader left it.
import { batch } from '@preact/signals'
import { useLayoutEffect, useState } from 'preact/hooks'
import type { useBridge } from '../../hooks/useBridge'
import { continuesAfter } from '../../signals/history-gaps'
import { archivedRange, getJsonlGeneration, prependJsonlEntries } from '../../signals/jsonl'
import { heldRows } from '../../signals/jsonl-store'
import { awaitPlace, giveUpPlace, placeOnTheWay, receivedPlaces, restoredPlaces } from '../../signals/restored-places'
import { tabScrollMemory } from '../../signals/scroll-memory'
import { activeTabId } from '../../signals/tabs'
import type { JsonlEntryData } from '../../types/jsonl'
import { olderPageRequest } from './older-page-request'
import { storedIndex } from './scroll-anchor'

/** The saved place and the part of the transcript around it, if the held rows do not reach it. */
function placeToRead(tab: string) {
  const saved = tabScrollMemory.get(tab)
  const anchor = saved && !saved.atBottom ? saved.anchor : null
  const first = heldRows(tab).find((row) => row._pos !== undefined)?._pos
  if (!anchor?.span || first === undefined || storedIndex(heldRows(tab), anchor.key) >= 0) return
  const [from, before] = anchor.span
  // Rows from there on are held and it is not one of them: it is of another transcript.
  if (first <= from) return
  return { saved, key: anchor.key, from, end: Math.min(before, first) }
}

/** True while a chat that is not `onScreen` yet waits for that part. */
export function useReachedPlace({ bridge, tab, hasRows, archived, generation, onScreen = true }: {
  bridge: ReturnType<typeof useBridge>
  tab: string | null
  hasRows: boolean
  archived: boolean
  generation: number
  onScreen?: boolean
}): boolean {
  const revision = tab && restoredPlaces.value.get(tab)
  const reading = `${tab ?? ''}|${String(generation)}|${String(revision)}`
  const [over, setOver] = useState('')
  // Before the hold of the opened chat (useRestoredPlace), which stands elsewhere meanwhile.
  useLayoutEffect(() => {
    if (!tab || !hasRows || archived) return
    const place = placeToRead(tab)
    if (!place) return
    const { saved, key, from, end } = place
    let page: ReturnType<typeof olderPageRequest> | undefined
    let read: JsonlEntryData[] = []
    const failed = () => {
      giveUpPlace(tab)
      setOver(reading)
    }
    const ask = (upTo: number) => {
      page = olderPageRequest(bridge, {
        tab, before: upTo, failed,
        // The reader who moved meanwhile has another place.
        current: () => placeOnTheWay(tab) && tabScrollMemory.get(tab) === saved && activeTabId.peek() === tab &&
          !archivedRange(tab) && generation === getJsonlGeneration(tab),
        received({ records, nextPos }) {
          read = [...records, ...read]
          if (nextPos !== undefined && nextPos > from) return ask(nextPos)
          failed()
          if (storedIndex(read, key) < 0) return
          batch(() => {
            prependJsonlEntries(tab, read)
            const rows = heldRows(tab)
            // Older pages may have come meanwhile: the rows that follow are not always the first ones.
            const tail = rows.findIndex((row) => row._pos !== undefined && row._pos >= end)
            if (tail > 0) continuesAfter(tab, rows.slice(0, tail), rows.slice(tail))
            receivedPlaces([tab])
          })
        },
      })
      page.send()
    }
    awaitPlace(tab)
    ask(end)
    return () => {
      page?.cancel()
      giveUpPlace(tab)
    }
  }, [tab, hasRows, archived, revision, generation])
  return !onScreen && !!tab && hasRows && !archived && over !== reading && !!placeToRead(tab)
}
