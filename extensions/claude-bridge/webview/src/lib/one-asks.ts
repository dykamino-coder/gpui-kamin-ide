import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { initializing, onePage } from '../signals/ui'
import { usePageRead } from './page-shown'

/** This page is the one of all that asks what concerns the whole program: the
 *  page of the chosen chat, or the only one there is. */
export const onePageAsks = (): boolean => !initializing.value && onePage.value?.front !== false

/** A question about the whole program, kept by the host. It stands in one page at
 *  a time and goes with the chosen chat. `known` turns true when this page has
 *  read it since its turn came: what was answered in another page is not shown,
 *  and what was chosen here so far is still there. */
export function useOneAsks(asks: boolean, read: (latest: () => boolean) => Promise<void>) {
  const [turn, setTurn] = useState(false)
  const asking = useRef(false)
  const { known, reread } = usePageRead(async (latest) => {
    // A failed read: what was read before is shown again.
    try { await read(latest) } finally { if (latest() && asking.current) setTurn(true) }
  })
  useLayoutEffect(() => {
    if (!asks) return
    asking.current = true
    void reread().catch(() => {})
    return () => { asking.current = false; setTurn(false) }
  }, [asks])
  return { reread, known: asks && turn && known }
}
