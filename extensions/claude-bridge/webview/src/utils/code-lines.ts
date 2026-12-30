// Thousands of coloured runs in one inline formatting context can take
// Chromium seconds to lay out. A pre already breaks at each newline. Give
// groups of complete lines their own layout, keeping the actual newlines
// between them for selection and Copy and the full width for scrolling.
const LINES = 32
const group = (html: string): string =>
  `<span style="display:inline-block;vertical-align:top">${html}</span>`

/** highlight.js emits escaped text and nested spans. Split only outside
 *  those spans, so a multi-line token keeps the same colour throughout. */
export function groupCodeLines(html: string): string {
  if (html.length < 8192 || !html.includes('<span')) return html
  const groups: string[] = []
  let depth = 0
  let lines = 0
  let start = 0
  for (const { index } of html.matchAll(/[<\n]/g)) {
    if (html[index] === '<') {
      depth += html[index + 1] === '/' ? -1 : 1
      continue
    }
    // Keep blank lines inside a group. A trailing newline in a pre
    // finishes its last line without starting another one.
    if (++lines < LINES || depth || html[index - 1] === '\n') continue
    groups.push(group(html.slice(start, index)))
    start = index + 1
    lines = 0
  }
  if (!start) return html
  groups.push(group(html.slice(start)))
  return groups.join('\n')
}
