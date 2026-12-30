// How the rail beside the chat folds a long history: up to RAIL_PLAIN parts
// each part has its own mark; above that the older ones go into groups of
// RAIL_GROUP and the newest stay single. Groups are counted from the start of
// the conversation, so a new part never moves the border of a group.
import { computed } from '@preact/signals'
import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { displaySegments, type DisplaySegment } from '../../signals/compact-segments'
import { getJsonlEntries } from '../../signals/jsonl'
import { replayProgressByTab } from '../../signals/replay-progress'
import { segmentNavByTab } from '../../signals/segment-nav'
import { STALLED_REASON, tabLoadFailures } from '../../signals/tab-load'
import { activeTabId } from '../../signals/tabs'

export const RAIL_PLAIN = 20
export const RAIL_GROUP = 10

/** How many groups lead a rail of `parts` marks; at least RAIL_GROUP marks follow them. */
export function railGroupCount(parts: number): number {
  return parts <= RAIL_PLAIN ? 0 : Math.floor((parts - RAIL_GROUP) / RAIL_GROUP)
}

const FACTS = ['key', 'ts', 'fromTs', 'toTs', 'resident', 'residentIdx', 'isLatest'] as const

let drawn: readonly DisplaySegment[] = []

/** The parts as the rail draws them. A new message only counts up the newest
 *  part, which the rail does not show: the list then stays the same one, and
 *  nothing on the rail renders again. */
export const railSegments = computed<readonly DisplaySegment[]>(() => {
  const next = displaySegments.value
  const last = next.length - 1
  const same = next.length === drawn.length && next.every((seg, i) =>
    FACTS.every((fact) => seg[fact] === drawn[i]![fact]) && (i === last || seg.count === drawn[i]!.count))
  if (!same) drawn = next
  return drawn
})

/** The rail and the inset of the rows beside it have one visibility rule. */
export const railState = computed(() => {
  const tab = activeTabId.value
  if (!tab || replayProgressByTab.value.has(tab)) return 'hidden'
  if (tabLoadFailures.value.get(tab) === STALLED_REASON && getJsonlEntries(tab).length) return 'stalled'
  if (segmentNavByTab.value.get(tab)?.status === 'failed') return 'failed'
  return railSegments.value.length >= 2 ? 'marks' : 'hidden'
})

interface Choice {
  tab: string | null
  /** The group the person opened; null when they closed the open one. Without a
   *  choice the group of the part being read is open. */
  group?: string | null
}

/** Which group is open, one at a time: the one the person opened, else the one
 *  with the part being read. Reading on in another group ends the choice. */
export function useRailGroups(tab: string | null, reading: string | null) {
  const [state, setState] = useState<Choice>({ tab })
  const shown = state.tab === tab && state.group !== undefined ? state.group : reading
  const isOpen = (key: string): boolean => key === shown

  // Read at the click: the marks keep one handler while the reader moves on.
  const now = useRef(shown)
  now.current = shown
  const toggle = useCallback((key: string) => setState({ tab, group: key === now.current ? null : key }), [tab])

  useLayoutEffect(() => {
    // Back at the newest part nothing else opens: an opened group stays for the look.
    setState((prev) => prev.group === undefined || (reading === null && prev.group !== null) ? prev : { tab })
  }, [reading, tab])

  return { isOpen, toggle }
}
