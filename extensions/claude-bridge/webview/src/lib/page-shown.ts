import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { NotSentError } from '@kamin/bridge-browser-client/not-sent'
import { workspaceOnline } from '../signals/connection'

/** The page is seen and, in a browser, connected. */
export const canRead = (): boolean => !document.hidden && workspaceOnline.peek()

/** Asks the host for state that comes back as an event, or says what this page
 *  shows. One that cannot leave is not an error of the view: a socket closes
 *  before the page hears of it, and the next connection asks and says it again. */
export function askHost(send: () => void): void {
  try { send() } catch (error) { if (!(error instanceof NotSentError)) throw error }
}

/** The host drops events for a hidden page: chat and Customize hide each other
 *  in KaminIDE. Events of a lost connection are gone too. A view of host state
 *  reads it again each time its page is shown or connected again. */
export function onPageShown(read: () => void, hidden?: () => void): () => void {
  const changed = () => { if (document.hidden) hidden?.(); else if (canRead()) read() }
  document.addEventListener('visibilitychange', changed)
  let online = workspaceOnline.peek()
  const unlinked = workspaceOnline.subscribe(now => {
    if (now === online) return
    online = now
    if (canRead()) read()
  })
  return () => { document.removeEventListener('visibilitychange', changed); unlinked() }
}

/** Reads host state as the view appears and again each time its page is shown.
 *  The subscription ends with the view: Preact ends a passive effect only after
 *  the next frame, and a view that is gone would still read. */
export function useShownRead(read: () => unknown, inputs: readonly unknown[]): void {
  useLayoutEffect(() => {
    if (canRead()) void read()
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
