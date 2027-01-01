import { useEffect, useRef } from 'preact/hooks'
import type { RefObject } from 'preact'

/** Keeps a log at its last line as `lines` come, unless the user has scrolled
 *  up from it. 24px tolerates sub-pixel rounding. */
export function useLogTail(lines: unknown): { ref: RefObject<HTMLDivElement | null>; onScroll: () => void } {
  const ref = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  useEffect(() => {
    const el = ref.current
    if (el && atEnd.current) el.scrollTop = el.scrollHeight
  }, [lines])
  const onScroll = (): void => {
    const el = ref.current
    if (el) atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
  }
  return { ref, onScroll }
}
