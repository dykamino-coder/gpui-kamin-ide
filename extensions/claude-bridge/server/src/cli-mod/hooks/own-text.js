// Which text in the CLI is Bridge's. The CLI rewrites what the server types: a tab
// becomes four spaces, invisible characters go, a long paste stands in the composer as
// `[Pasted text #1 +5 lines]`, the path of a picture becomes `[Image #1]` in front. The
// numbers are the CLI's own and change when it gives a text back. In doubt a text is the
// person's.

const TAG = /\[Image #\d+\]/g
const PICTURE = /^(?:\/|[a-z]:[\\/]).*\.(?:png|jpe?g|gif|webp)$/i
const PASTED = /\s*<pasted_content id="(\w+)">\n([\s\S]*?)\n<\/pasted_content id="\1">\s*/g
const BLANK = /[\s\p{Cf}]/u

/** @param {string} text */
function parts(text) {
  let plain = text.normalize('NFC').replace(/\p{Cf}/gu, '')
  // The history a message carries can hold pastes of its own.
  for (let wrapped = ''; plain !== wrapped;) plain = (wrapped = plain).replace(PASTED, '\n$2\n')
  const paths = []
  const words = []
  for (const line of plain.replace(TAG, '').split('\n')) (PICTURE.test(line.trim()) ? paths : words).push(line)
  const pictures = paths.length + (plain.match(TAG)?.length ?? 0)
  return { paths, pictures, words: words.join('\n').replace(/\s+/g, ' ').trim() }
}

/** A prompt the CLI took is the whole text the server sent. A picture counts by its path
 * where the CLI left one. @param {string} sent @param {string} seen */
export function sameText(sent, seen) {
  const own = parts(sent)
  const other = parts(seen)
  return (
    own.words === other.words &&
    own.pictures === other.pictures &&
    (own.words !== '' || own.pictures > 0) &&
    other.paths.every((path) => own.paths.includes(path))
  )
}

/** Where the last rows of `box` are `words`, blanks aside; -1 when they are not.
 * @param {string} words @param {string} box */
function tailAt(words, box) {
  let at = box.length
  for (let i = words.length; i > 0; i--) {
    if (BLANK.test(words[i - 1])) continue
    while (at > 0 && BLANK.test(box[at - 1])) at--
    if (box[at - 1] !== words[i - 1]) return -1
    at--
  }
  while (at > 0 && box[at - 1] !== '\n' && BLANK.test(box[at - 1])) at--
  return at
}

/** Where the text the server sent stands as the last rows of the composer; -1 when it does not.
 * @param {string} sent @param {string} box */
export function standsLast(sent, box) {
  const lines = sent.normalize('NFC').replace(/\r\n?/g, '\n').split('\n')
  const words = lines.filter((line) => !PICTURE.test(line.trim()))
  const found = standing(words, lines.length - words.length, box)
  // A picture the CLI could not read stays there as its path.
  return found < 0 && words.length < lines.length ? standing(lines, 0, box) : found
}

/** @param {string[]} lines @param {number} pictures @param {string} box */
function standing(lines, pictures, box) {
  const rows = lines.length - 1
  const pasted = new RegExp(`\\[Pasted text #\\d+${rows ? ` \\+${rows} lines?` : ''}\\]\\s*$`).exec(box)
  // A shell line loses its mark: the composer shows it as a mode.
  let at = pasted ? pasted.index : tailAt(lines.join('\n').replace(/^!\s*/, ''), box)
  if (at > 0 && box[at - 1] === '!') at--
  if (at < 0) return at
  if (pictures) {
    const tags = new RegExp(`(?:\\[Image #\\d+\\]\\s*){${pictures}}$`).exec(box.slice(0, at))
    if (!tags) return -1
    at = tags.index
  }
  return at === 0 || box[at - 1] === '\n' ? at : -1
}

const NUMBERED = /\[(?:Pasted text|Image) #\d+/g

/** The CLI numbers what it folds: a prompt it hands back unread keeps the numbers it was `shown` with,
 * and another paste of the same size has its own. @param {string} shown @param {string} rows */
export function sameNumbers(shown, rows) {
  const own = shown.match(NUMBERED) ?? []
  return (rows.match(NUMBERED) ?? []).every((tag) => own.includes(tag))
}
