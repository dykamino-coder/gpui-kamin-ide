// How the rail beside the chat folds a long history: up to RAIL_PLAIN parts
// each part has its own mark; above that the older ones go into groups of
// RAIL_GROUP and the newest stay single. Groups are counted from the start of
// the conversation, so a new part never moves the border of a group.
import { computed } from '@preact/signals'
import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { displaySegments, type DisplaySegment } from '../../signals/compact-segments'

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

interface Choice {
  tab: string | null
  /** Groups the person opened. */
  opened: ReadonlySet<string>
  /** The group of the part being read, when the person closed it. */
  closed: string | null
}

/** Which groups are open: those the person opened, and the one with the part
 *  being read until they close it or read on in another. */
export function useRailGroups(tab: string | null, reading: string | null) {
  const [state, setState] = useState<Choice>({ tab, opened: new Set(), closed: null })
  const choice = state.tab === tab ? state : { tab, opened: new Set<string>(), closed: null }
  const isOpen = (key: string): boolean => choice.opened.has(key) || (key === reading && choice.closed !== key)

  // Read at the click: the marks keep one handler while the reader moves on.
  const now = useRef(reading)
  now.current = reading
  const toggle = useCallback((key: string) => setState((prev) => {
    const isRead = key === now.current
    const { opened: before, closed } = prev.tab === tab ? prev : { opened: new Set<string>(), closed: null }
    const opened = new Set(before)
    const open = opened.delete(key) || (isRead && closed !== key)
    if (!open) opened.add(key)
    return { tab, opened, closed: !isRead ? closed : open ? key : null }
  }), [tab])

  useLayoutEffect(() => {
    setState((prev) => prev.closed !== null && prev.closed !== reading ? { ...prev, closed: null } : prev)
  }, [reading])

  return { isOpen, toggle }
}
