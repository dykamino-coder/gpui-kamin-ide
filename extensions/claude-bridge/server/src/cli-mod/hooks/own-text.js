// Which text in the CLI is Bridge's: only one that is proven to be. Claude Code (2.1.354, live)
// rewrites what the server types in a fixed way, so nothing here is compared by likeness. A tab
// becomes four spaces, invisible characters go, blanks around the whole text are cut. A long paste
// stands in the composer as `[Pasted text #1 +5 lines]` and goes out wrapped. The row that is a
// picture's path leaves the text for `[Image #1]` in front, unless the CLI cannot read the picture.
// The numbers are the CLI's own: no two pastes share one. Any other text is the person's.

const PICTURE = /^(?:\/|[a-z]:[\\/]).*\.(?:png|jpe?g|gif|webp)$/i
const TAG = /\[(?:Pasted text|Image) #(\d+)/g
const IMAGES = /^(?:\[Image #\d+\] ?)*/
const FOLDED = /^\[Pasted text #\d+(?: \+(\d+) lines?)?\]$/
const WRAPPED = /^\s*<pasted_content id="(\w+)">\n([\s\S]*)\n<\/pasted_content id="\1">\s*$/

/** @param {string} text */
const rewritten = (text) =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    .replace(/<\\(\/?pasted_content)/g, '<$1')
    .normalize('NFC')
    .replace(/[\p{Cf}\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu, '')
    .trim()

/** The pictures' rows the CLI took out of the text that was sent: each other row of it was seen, in
 * the same order, and nothing else was. Undefined when it is another text. The chat's receipts are
 * compared by the same function (submission-contract/prompt-text.ts).
 * @param {readonly string[]} sent @param {readonly string[]} seen @returns {string[] | undefined} */
export function takenRows(sent, seen) {
  const taken = []
  let at = 0
  for (const row of sent) {
    if (at < seen.length && row === seen[at]) at++
    else if (PICTURE.test(row.trim())) taken.push(row)
    else return undefined
  }
  return at === seen.length ? taken : undefined
}

/** The CLI's numbers in a text. @param {string} text */
export function numbers(text) {
  return [...text.matchAll(TAG)].map((tag) => Number(tag[1]))
}

/** The CLI put pictures of the text into the composer. @param {{text: string, shown?: string}} own */
export function pictured({ text, shown }) {
  return shown !== undefined && shown !== text && shown.startsWith('[Image #')
}

/** The pictures in front, and the text behind them. @param {string} seen */
function parts(seen) {
  const text = seen.trim()
  const tags = IMAGES.exec(text)?.[0] ?? ''
  return { pictures: numbers(tags), rest: text.slice(tags.length) }
}

/** @param {string} sent @param {string} rest @param {number} pictures */
function same(sent, rest, pictures) {
  const own = rewritten(sent)
  const other = rewritten(rest)
  if (!pictures) return own === other && own !== ''
  // A picture's row leaves blank ones behind.
  const rows = (/** @type {string} */ text) => text.split('\n').filter((row) => row.trim())
  return takenRows(rows(own), rows(other))?.length === pictures
}

/** The prompt the CLI took is the whole text the server sent. `shown`: how that one stood in the
 * composer, which tells its pictures from others.
 * @param {string} sent @param {string} seen @param {string} [shown] */
export function sameText(sent, seen, shown) {
  if (same(sent, seen, 0)) return true // also a text that quotes a tag
  const { pictures, rest } = parts(seen)
  const own = shown === undefined ? pictures : numbers(shown)
  return (
    pictures.every((number) => own.includes(number)) && same(sent, WRAPPED.exec(rest)?.[2] ?? rest, pictures.length)
  )
}

/** The CLI can show the text the server sent like this. It proves nothing about a folded paste, whose
 * words are not seen, nor about a picture: the caller knows whose the numbers are.
 * @param {string} sent @param {string} seen @param {boolean} [fold] */
export function mayShow(sent, seen, fold = true) {
  if (same(sent, seen, 0)) return true
  const { pictures, rest } = parts(seen)
  const folded = fold && FOLDED.exec(rest)
  if (!folded) return same(sent, rest, pictures.length)
  const rows = Number(folded[1] ?? 0) + 1 + pictures.length
  return [sent, sent.trim()].some((text) => text.split(/\r\n?|\n/).length === rows)
}

const CUT = /\[\.\.\.Truncated text #\d+ \+\d+ lines\.\.\.\]/

/** The CLI shows only the two ends of a very long text, with its mark between them.
 * @param {string} text @param {string} seen */
export function cutShort(text, seen) {
  const mark = CUT.exec(seen)
  if (!mark || seen.length >= text.length) return false
  return text.startsWith(seen.slice(0, mark.index)) && text.endsWith(seen.slice(mark.index + mark[0].length))
}

/** The last rows of `box`, as many as `rows` has, and where they begin.
 * @param {string} box @param {string} rows */
export function lastRows(box, rows) {
  const lines = box.trimEnd().split('\n')
  const tail = lines.splice(-rows.trim().split('\n').length).join('\n')
  return { tail, start: lines.length ? lines.join('\n').length + 1 : 0 }
}

/** Where a text of Bridge's stands as the last rows of the composer; -1 when it does not. `shown`: how
 * the CLI had it there, which must be the same to the letter and the number. A shell line loses its
 * mark. @param {string} shown @param {string} box */
export function standsLast(shown, box) {
  const { tail, start } = lastRows(box, shown)
  const rows = rewritten(tail)
  return rows !== '' && rows === rewritten(shown) ? start : -1
}
