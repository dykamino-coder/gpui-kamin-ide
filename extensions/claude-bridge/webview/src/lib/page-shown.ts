import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks'

/** The host drops events for a hidden page: chat and Customize hide each other
 *  in KaminIDE. A view of host state reads it again each time its page is shown. */
export function onPageShown(read: () => void, hidden?: () => void): () => void {
  const changed = () => { if (document.hidden) hidden?.(); else read() }
  document.addEventListener('visibilitychange', changed)
  return () => document.removeEventListener('visibilitychange', changed)
}

/** Reads host state as the view appears and again each time its page is shown.
 *  The subscription ends with the view: Preact ends a passive effect only after
 *  the next frame, and a view that is gone would still read. */
export function useShownRead(read: () => unknown, inputs: readonly unknown[]): void {
  useLayoutEffect(() => {
    if (!document.hidden) void read()
    return onPageShown(() => void read())
  }, inputs)
}

/** Host state that is shown only while it is known to be current. `known` turns
 *  false as the page is hidden, so the first frame after it is shown has nothing
 *  outdated, and true when the read made on showing has finished. Reads overlap:
 *  `read` must apply its answer only while `latest()` holds. */
export function usePageRead(read: (latest: () => boolean) => Promise<void>) {
  const [known, setKnown] = useState(true)
  const runs = useRef(0)
  const reader = useRef(read)
  reader.current = read
  const reread = useCallback(async (): Promise<void> => {
    const run = ++runs.current
    const latest = () => run === runs.current
    try { await reader.current(latest) } finally { if (latest()) setKnown(!document.hidden) }
  }, [])
  useLayoutEffect(() => onPageShown(
    () => { void reread().catch(() => { /* what was read before is shown again */ }) },
    () => { runs.current++; setKnown(false) },
  ), [])
  return { known, reread }
}
