import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { JSX } from 'preact'
import { queueLabels } from './queue-labels'
import { rememberUserText, userTextExpanded } from './user-bubble-state'
import { measureUserLines } from './user-text-lines'

/** Characters a user message row draws until asked for the rest. A pasted
 *  4.8 MB message drawn whole blocked the page for about a second at every
 *  render; long tool output is folded the same way (BashToolRender). */
export const USER_TEXT_PREVIEW_CHARS = 16_000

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
    const measure = () => {
      cancel()
      if (ref.current) cancel = measureUserLines(ref.current, text, (lines, height) => setMeasurement({ lines, height }))
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    if (ref.current) observer?.observe(ref.current)
    return () => { cancel(); observer?.disconnect() }
  }, [text, key])
  const long = measurement ? measurement.lines > 20 : text.length > USER_TEXT_PREVIEW_CHARS
  const folded = long && !expanded
  const labels = queueLabels()
  return <div class="user-text" data-folded={folded ? 'true' : undefined}>
    <div class="user-text-clip" style={folded ? { maxHeight: `${10 * (measurement?.height ?? 20)}px` } : undefined}>
      <div ref={ref} class="entry-text">{folded ? text.slice(0, USER_TEXT_PREVIEW_CHARS) : text}</div>
    </div>
    {long && <button class="user-text-toggle" type="button" aria-expanded={!folded} onClick={() => {
      rememberUserText(key, !expanded); setExpanded(!expanded)
    }}>{expanded ? labels.collapse : labels.expand(measurement?.lines)}</button>}
  </div>
}
