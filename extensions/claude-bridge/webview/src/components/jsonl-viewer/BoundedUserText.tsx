import { Button } from '../ui/Button'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { JSX } from 'preact'
import { queueLabels } from './queue-labels'
import { rememberUserText, userTextExpanded } from './user-bubble-state'
import { measureUserLines, USER_TEXT_PREVIEW_CHARS } from './user-text-lines'

// Off-screen rows do not receive a measured size until Chromium lays them
// out. Explicit line breaks can establish the fold before the first paint.
function initiallyFolded(text: string): boolean {
  if (text.length > USER_TEXT_PREVIEW_CHARS) return true
  let start = 0
  for (let i = 0; i < 20; i++) {
    const end = text.indexOf('\n', start)
    if (end < 0) return false
    start = end + 1
  }
  return start < text.length
}

/** The text of a user message, bounded: the start of a long one, and a button
 *  that draws all of it. Copy / Save (MessageActions) always take the whole. */
export function BoundedUserText({ text, stateKey = '' }: { text: string; stateKey?: string }): JSX.Element {
  const key = stateKey || text.slice(0, 100)
  const [expanded, setExpanded] = useState(() => userTextExpanded(key))
  const [measurement, setMeasurement] = useState<{ lines: number; height: number }>()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    setExpanded(userTextExpanded(key))
    let cancel = () => {}
    const measure = (box?: DOMRectReadOnly) => {
      cancel()
      if (!ref.current) return
      cancel = measureUserLines(ref.current, text, (lines, height) => {
        setMeasurement(previous => {
          if (lines <= 20 && text.length <= USER_TEXT_PREVIEW_CHARS) return undefined
          return previous?.lines === lines && previous.height === height ? previous : { lines, height }
        })
      }, box)
    }
    // ResizeObserver delivers the initial size before paint. Reading every new
    // row in the commit hook would force layout of the entire history window.
    if (typeof ResizeObserver === 'undefined') {
      measure()
      return () => cancel()
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) measure(entry.contentRect)
    })
    if (ref.current) observer.observe(ref.current)
    return () => { cancel(); observer.disconnect() }
  }, [text, key])
  const long = measurement ? measurement.lines > 20 : initiallyFolded(text)
  const folded = long && !expanded
  const labels = queueLabels()
  return <div class="user-text" data-folded={folded ? 'true' : undefined}>
    <div class="user-text-clip" style={folded ? { maxHeight: `${10 * (measurement?.height ?? 20)}px` } : undefined}>
      <div ref={ref} class="entry-text">{folded ? text.slice(0, USER_TEXT_PREVIEW_CHARS) : text}</div>
    </div>
    {long && <Button size="compact" variant="ghost" class="user-text-toggle" aria-expanded={!folded} onClick={() => {
      rememberUserText(key, !expanded); setExpanded(!expanded)
    }}>{expanded ? labels.collapse : labels.expand(measurement?.lines)}</Button>}
  </div>
}
