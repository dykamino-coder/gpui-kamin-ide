import type { JSX } from 'preact'
import { useRef } from 'preact/hooks'
import { GrowingMarkdown, renderMarkdown } from '../../utils/render-markdown'
import light from '../ui/WaitingLight.module.css'

interface JsonlTextBlockProps {
  text: string
  role?: string
  /** Append a blinking cursor at the end (used during MITM streaming). */
  isStreaming?: boolean
}

export function JsonlTextBlock({ text, isStreaming }: JsonlTextBlockProps): JSX.Element {
  const growing = useRef<GrowingMarkdown>(undefined)
  if (!isStreaming) {
    growing.current = undefined
    return (
      <div
        class="block-text"
        dangerouslySetInnerHTML={{ __html: renderMarkdown(text, { workspaceLinks: true }) }}
      />
    )
  }
  // Streaming but no text yet — model started a new text-block but the first
  // delta hasn't landed (typical 200-2000ms gap between content_block_start
  // and first content_block_delta). Show a shimmering skeleton so the bubble
  // looks alive instead of a bare blinking cursor on empty space.
  if (text.length === 0) {
    return (
      <div class="block-text block-text-skeleton" aria-hidden="true">
        <span class={light.placeholder} />
        <span class={light.placeholder} />
        <span class={light.placeholder} />
      </div>
    )
  }
  // Delimiters can arrive with the first word of the next block. Rendering
  // those newlines as a plain tail for even one frame adds phantom lines.
  // Keep the token animation for a single prose paragraph.
  const plain = !text.includes('\n') && !/^ {0,3}(?:[#>~`*+-]|\d+[.)])/.test(text)
  growing.current ??= new GrowingMarkdown()
  return (
    <div class="block-text streaming-text">
      {plain ? <StreamingTail text={text} /> :
        growing.current.render(text, { workspaceLinks: true }).map((html, i) => (
          <div key={i} dangerouslySetInnerHTML={{ __html: html }} />
        ))}
    </div>
  )
}

/** Renders the fresh tail: one span for each DELTA with the same blur→focus.
 *  Shown pieces are keyed by where they start, so they do not blur again. */
const MAX_ANIMATED_TAIL_CHARS = 400

function StreamingTail({ text }: { text: string }): JSX.Element {
  // Bound the animated window even for a single long paragraph.
  // A span for each DELTA, not for each character: that would mount up to
  // 400 vnodes in EVERY streamed frame. The deltas are found by comparing
  // with the text before (the rAF flush has merged the stream already). Each
  // is keyed by where it starts, so shown pieces are neither mounted nor
  // blurred again. MAX_ANIMATED_TAIL_CHARS still limits the window: older
  // pieces merge into one stable span.
  const prevRef = useRef('')
  const chunksRef = useRef<Array<{ start: number; end: number }>>([])
  const grew = text.startsWith(prevRef.current)
  if (!grew) chunksRef.current = [] // another tail (replace/flush): start anew
  const from = grew ? prevRef.current.length : 0
  if (text.length > from) chunksRef.current.push({ start: from, end: text.length })
  prevRef.current = text
  const cutoff = Math.max(0, text.length - MAX_ANIMATED_TAIL_CHARS)
  chunksRef.current = chunksRef.current.filter((c) => c.end > cutoff)
  const chunks = chunksRef.current
  const stableEnd = chunks.length ? Math.max(chunks[0].start, cutoff) : text.length
  return (
    <span class="stream-fresh">
      {stableEnd > 0 && <span>{text.slice(0, stableEnd)}</span>}
      {chunks.map((c) => {
        const s = Math.max(c.start, stableEnd)
        if (s >= c.end) return null
        return (
          <span key={c.start} class="stream-token">
            {text.slice(s, c.end)}
          </span>
        )
      })}
    </span>
  )
}
