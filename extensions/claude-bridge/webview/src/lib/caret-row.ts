// Is the caret of a field on the first or on the last row the person sees? A
// long line is wrapped by the width, and the field itself does not tell where.
const SAME = ['font', 'letterSpacing', 'wordSpacing', 'tabSize', 'textIndent', 'lineHeight', 'padding',
  'wordBreak', 'overflowWrap', 'direction'] as const
/** A line longer than this has more rows than the caret's own. */
const LONG = 20_000

export function caretAtEdge(field: HTMLTextAreaElement, edge: 'first' | 'last'): boolean {
  const at = field.selectionStart
  const from = field.value.lastIndexOf('\n', at - 1) + 1
  const next = field.value.indexOf('\n', at)
  if (edge === 'first' ? from > 0 : next >= 0) return false
  const line = field.value.slice(from, next < 0 ? undefined : next)
  if (!line) return true
  if (line.length > LONG) return false
  const copy = document.createElement('div')
  const style = getComputedStyle(field)
  for (const name of SAME) copy.style[name] = style[name]
  Object.assign(copy.style, { position: 'fixed', visibility: 'hidden', boxSizing: 'border-box',
    whiteSpace: 'pre-wrap', width: `${field.clientWidth}px` })
  // An empty element is no place to break a word at.
  const caret = document.createElement('span'), end = document.createElement('span')
  if (edge === 'first') copy.append(end, line.slice(0, at - from), caret, line.slice(at - from))
  else copy.append(line.slice(0, at - from), caret, line.slice(at - from), end)
  document.body.append(copy)
  const same = caret.offsetTop === end.offsetTop
  copy.remove()
  return same
}