import { useLayoutEffect, useRef } from 'preact/hooks'

export function useAgentScroll(entries: readonly unknown[]) {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  // Remember the reader's position before the next batch changes the height.
  // The bounded window can grow in pixels even when its row count is fixed.
  const following = useRef(true)
  const contentRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const el = bodyRef.current
    const content = contentRef.current
    if (!el || !content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (following.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(content)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (el && following.current && typeof ResizeObserver === 'undefined') el.scrollTop = el.scrollHeight
  }, [entries.length, entries.at(-1)])
  return { bodyRef, contentRef, following }
}
