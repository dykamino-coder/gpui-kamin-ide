import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { memo } from 'preact/compat'
import { useLayoutEffect, useRef } from 'preact/hooks'
import type { DisplaySegment } from '../../signals/compact-segments'
import { RAIL_GROUP } from './rail-groups'
import { groupLabel, partLabel } from './rail-labels'
import styles from './SegmentRail.module.css'

interface MarksProps {
  segs: readonly DisplaySegment[]
  first: number
  /** The part being read, when it is one of these. */
  current: string | null
  onPick: (seg: DisplaySegment) => void
}

/** The marks of the parts from `first` to `end`. */
export const RailMarks = memo(function RailMarks({ segs, first, end, current, onPick }: MarksProps & { end: number }): JSX.Element {
  return (
    <>
      {segs.slice(first, end).map((seg, i) => {
        const label = partLabel(segs, first + i)
        return (
          <Button size="bare"
            key={seg.key}
            data-seg-key={seg.key}
            data-tooltip={label}
            data-tooltip-side="right"
            aria-label={label}
            aria-current={seg.key === current ? 'true' : undefined}
            onClick={() => onPick(seg)}
          >
            <span />
          </Button>
        )
      })}
    </>
  )
})

/** One mark for RAIL_GROUP parts; a click shows their own marks under it. */
export const RailGroup = memo(function RailGroup({ segs, first, current, onPick, open, onToggle }: MarksProps & {
  open: boolean
  onToggle: (key: string) => void
}): JSX.Element {
  const key = segs[first]!.key
  const label = groupLabel(segs, first, RAIL_GROUP)
  const head = useRef<HTMLButtonElement>(null)
  const parts = useRef<HTMLDivElement>(null)
  // A group that closes by itself takes its marks away: focus goes to the group.
  const losesFocus = !open && !!parts.current?.contains(document.activeElement)
  useLayoutEffect(() => {
    if (losesFocus) head.current?.focus({ preventScroll: true })
  }, [losesFocus])
  return (
    <div class={styles.group} data-rail-group={key}>
      <Button size="bare"
        buttonRef={head}
        class={styles.head}
        data-tooltip={label}
        data-tooltip-side="right"
        aria-label={label}
        aria-expanded={open}
        aria-current={current && !open ? 'true' : undefined}
        onClick={() => onToggle(key)}
      >
        <span />
      </Button>
      {open && (
        <div ref={parts} role="group" aria-label={label} class={styles.parts}>
          <RailMarks segs={segs} first={first} end={first + RAIL_GROUP} current={current} onPick={onPick} />
        </div>
      )}
    </div>
  )
})
