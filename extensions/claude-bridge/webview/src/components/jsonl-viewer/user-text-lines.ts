/** Измеряем тем же шрифтом и шириной. Большая вставка никогда не попадает
 * целиком в скрытый DOM: считаем абзацы порциями, повторяющиеся кэшируем. */
export function measureUserLines(source: HTMLElement, text: string, done: (lines: number, height: number) => void): () => void {
  const css = getComputedStyle(source)
  const height = parseFloat(css.lineHeight) || 20
  const width = source.getBoundingClientRect().width
  if (!width) { done(text.split('\n').length, height); return () => {} }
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
  if (text.length <= 16_000) {
    done(count(text), height); mirror.remove(); return () => {}
  }
  let cancelled = false, timer: ReturnType<typeof setTimeout> | undefined
  let offset = 0, total = 0, carry = ''
  const cache = new Map<string, number>()
  const range = document.createRange()
  const run = () => {
    const start = performance.now()
    while (!cancelled && offset < text.length) {
      const end = text.indexOf('\n', offset)
      const boundary = end < 0 ? text.length : end
      const next = Math.min(boundary, offset + 12_000)
      const part = carry + text.slice(offset, next)
      let lines = cache.get(part)
      if (lines === undefined) { lines = count(part); if (cache.size < 256) cache.set(part, lines) }
      if (next < boundary && lines > 1) {
        // Последняя визуальная строка переносится в следующую порцию.
        mirror.textContent = part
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
      } else if (next < boundary) {
        carry = part; offset = next
      } else {
        total += lines; carry = ''; offset = end < 0 ? text.length : end + 1
      }
      if (performance.now() - start >= 4) { timer = setTimeout(run, 0); return }
    }
    if (!cancelled) { done(total, height); mirror.remove() }
  }
  timer = setTimeout(run, 0)
  return () => { cancelled = true; clearTimeout(timer); mirror.remove() }
}
