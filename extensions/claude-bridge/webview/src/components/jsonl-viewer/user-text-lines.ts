export const USER_TEXT_PREVIEW_CHARS = 4096
// Bound a single synchronous text layout, even for multi-megabyte lines.
const MEASURE_CHARS = 1536

/** Measures with the same font and width. A large paste never gets into the hidden
 * DOM as a whole: its paragraphs are counted in portions, and repeated ones are kept. */
export function measureUserLines(
  source: HTMLElement,
  text: string,
  done: (lines: number, height: number) => void,
  bounds?: Pick<DOMRectReadOnly, 'width' | 'height'>,
): () => void {
  const css = getComputedStyle(source)
  const height = parseFloat(css.lineHeight) || 20
  const { width, height: rendered } = bounds ?? source.getBoundingClientRect()
  if (!width) { done(text.split('\n').length, height); return () => {} }
  // Only the parent clips. The inner node still lays out every wrapped line
  // of the complete preview, so reading its height needs no second DOM tree.
  if (text.length <= USER_TEXT_PREVIEW_CHARS) {
    done(Math.max(1, Math.round(rendered / height)), height)
    return () => {}
  }
  const mirror = document.createElement('div')
  // Chromium leaves the font shorthand empty when feature/variation settings
  // are present. Copy longhands so the mirror cannot fall back to body text.
  for (const name of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch',
    'fontVariant', 'fontFeatureSettings', 'fontVariationSettings', 'letterSpacing',
    'wordSpacing', 'tabSize', 'whiteSpace', 'wordBreak', 'overflowWrap'] as const) {
    mirror.style[name] = css[name]
  }
  Object.assign(mirror.style, { position: 'fixed', left: '-100000px', top: '0', width: `${width}px`,
    lineHeight: `${height}px`, visibility: 'hidden', pointerEvents: 'none', contain: 'layout style paint' })
  document.body.append(mirror)
  const count = (value: string) => {
    mirror.textContent = value || ' '
    return Math.max(1, Math.round(mirror.getBoundingClientRect().height / height))
  }
  let cancelled = false, timer: ReturnType<typeof setTimeout> | undefined
  let offset = 0, total = 0, carry = ''
  const cache = new Map<string, number>()
  const range = document.createRange()
  const run = () => {
    const start = performance.now()
    while (!cancelled && offset < text.length) {
      // End at a complete line when possible. Searching only this slice
      // avoids scanning the entire remaining suffix on every chunk.
      const chunk = text.slice(offset, offset + MEASURE_CHARS)
      const newline = chunk.lastIndexOf('\n')
      const complete = newline >= 0 || offset + chunk.length === text.length
      const next = offset + (newline < 0 ? chunk.length : newline + 1)
      const part = carry + text.slice(offset, next)
      let lines = cache.get(part)
      if (lines === undefined) { lines = count(part); if (cache.size < 256) cache.set(part, lines) }
      if (!complete && lines > 1) {
        // The last visual line moves to the next portion.
        if (mirror.textContent !== part) mirror.textContent = part
        const node = mirror.firstChild!
        const top = (at: number) => {
          range.setStart(node, at); range.setEnd(node, at + 1)
          return range.getBoundingClientRect().top
        }
        const lastTop = top(part.length - 1)
        let low = 0, high = part.length - 1
        while (low < high) {
          const mid = (low + high) >>> 1
          if (top(mid) < lastTop - 0.5) low = mid + 1; else high = mid
        }
        carry = part.slice(low); total += lines - 1; offset = next
      } else if (!complete) {
        carry = part; offset = next
      } else {
        total += lines; carry = ''; offset = next
      }
      if (performance.now() - start >= 4) { timer = setTimeout(run, 0); return }
    }
    if (!cancelled) { done(total, height); mirror.remove() }
  }
  timer = setTimeout(run, 0)
  return () => { cancelled = true; clearTimeout(timer); mirror.remove() }
}
