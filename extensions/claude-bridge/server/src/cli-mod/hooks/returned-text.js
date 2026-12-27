// The text the CLI puts back into its composer (2.1.354, live): a typed prompt
// that a hook refused, that Esc met before its hooks ended, or that was stopped
// before its answer. It comes back under what the person typed meanwhile; prompts
// still queued come back joined, one per line. A long paste stands there as
// `[Pasted text #1 +5 lines]`.
//
// Bridge shows those messages itself, so its own texts must not stay there: the
// next text typed into the composer, or an Enter, would send them again. Only a
// text Bridge delivered is taken out. What the person typed is never touched.

/** How long after its cause a text is still expected back. It comes at once; a loaded host shows it later. */
const RETURN_MS = 5000
/** A stopped turn may give its text back or not: how long the next text waits to learn which. */
const SETTLE_MS = 500
/** Nothing reports a prompt whose hooks Esc ended: the wait for their answer has an end too. */
const HOOKS_MS = 60_000
const KEPT = 32

/** `until`: while the text may come back; undefined when nothing has happened to it.
 * `awaited`: until then the next text is not typed, the two would meet in the composer.
 * @typedef {{text: string, turnId?: string, until?: number, awaited?: number}} Delivered */
/** `armed`: the text the server types into the composer next, until the CLI takes it from there;
 * `submission`: whose it is; `taken`: how long another one waits for that.
 * @typedef {{armed?: string, submission?: string, taken?: number, delivered: Delivered[]}} Returned */

/** @returns {Returned} */
export function createReturned() {
  return { armed: undefined, delivered: [] }
}

/** The composer is free and the server types `text` next: nothing is expected back into it now.
 * @param {Returned} returned @param {{text?: string, submissionId?: string}} command */
export function armed(returned, { text, submissionId }) {
  returned.armed = text
  returned.submission = submissionId
  returned.taken = undefined
  for (const item of returned.delivered) item.until = item.awaited = undefined
}

const mayReturn = ({ until }, now) => until !== undefined && now <= until

/** The CLI may be giving a text back now. While the server types one, nothing is taken
 * out: the same message can be sent again. @param {Returned} returned @param {number} now */
export function expected(returned, now) {
  return returned.armed === undefined && returned.delivered.some((item) => mayReturn(item, now))
}

/** The server never pressed Enter on the text it was about to type: nothing will take it from the
 * composer, and what of it stands there is Bridge's. @param {Returned} returned @param {string} [submissionId] */
export function neverSent(returned, submissionId) {
  if (returned.armed === undefined || !submissionId || returned.submission !== submissionId) return
  returned.delivered.push({ text: returned.armed })
  returned.armed = undefined
}

/** The next text must wait: the CLI has not taken the one before from the composer yet (it says so
 * some time after Enter, an image later still), its hooks have not answered, or it is on its way
 * back. @param {Returned} returned @param {string} submissionId @param {number} now */
export function returning(returned, submissionId, now) {
  if (returned.armed !== undefined && returned.submission !== submissionId) {
    returned.taken ??= now + RETURN_MS
    if (now < returned.taken) return true
  }
  return returned.delivered.some(({ awaited }) => awaited !== undefined && now < awaited)
}

/** @param {Returned} returned @param {string} text @returns {Delivered} */
export function noteDelivered(returned, text) {
  // An earlier prompt whose hooks never answered was given up with Esc.
  for (const earlier of returned.delivered) if (earlier.until === Infinity) earlier.until = earlier.awaited = undefined
  const item = { text, until: Infinity }
  returned.delivered.push(item)
  if (returned.delivered.length > KEPT) returned.delivered.shift()
  return item
}

const PASTED = /\s*<pasted_content id="(\w+)">\n([\s\S]*?)\n<\/pasted_content id="\1">\s*/g
const TAGS = /\[Image #\d+\]/g

/** What identifies a line whatever the composer does to blanks, tabs and invisible characters.
 * @param {string} text */
const lines = (text) =>
  text
    .split('\n')
    .map((line) => line.replace(/[^\p{L}\p{N}]+/gu, ''))
    .filter(Boolean)

/** A prompt the CLI took from its composer. It is Bridge's when every line of it is a line of
 * the text the server was about to type or of one before: an image path has become a tag there.
 * @param {Returned} returned @param {{text: string, origin?: {kind?: string}}} prompt */
export function deliveredPrompt(returned, { text, origin }) {
  if (origin?.kind !== 'composer' || returned.armed === undefined) return undefined
  const own = (prompt) => lines(prompt.replace(PASTED, '\n$2\n').replace(TAGS, ''))
  const known = new Set([returned.armed, ...returned.delivered.map((item) => item.text)].flatMap(own))
  if (!own(text).every((line) => known.has(line))) return undefined
  returned.armed = undefined
  const item = noteDelivered(returned, text)
  item.awaited = Infinity
  return item
}

/** @param {Delivered} item @param {number} now */
export function hooksStarted(item, now) {
  if (item.awaited === Infinity) item.awaited = now + HOOKS_MS
}

/** The prompt's hooks have answered. A refused one that was typed always comes back.
 * @param {Delivered} item @param {boolean} dropped @param {number} now */
export function promptAnswered(item, dropped, now) {
  const typed = item.awaited !== undefined
  item.until = dropped ? now + RETURN_MS : undefined
  item.awaited = dropped && typed ? item.until : undefined
}

/** @param {Returned} returned @param {string} turnId */
export function turnStarted(returned, turnId) {
  for (const item of returned.delivered) {
    item.turnId ??= turnId
    if (item.until === Infinity) item.until = item.awaited = undefined
  }
}

/** A stopped turn gives back its own prompt and those queued behind it.
 * @param {Returned} returned @param {{turnId: string, isAborted?: boolean}} turn @param {number} now */
export function turnEnded(returned, { turnId, isAborted }, now) {
  if (!isAborted) returned.delivered = returned.delivered.filter((item) => item.turnId !== turnId)
  else for (const item of returned.delivered) [item.until, item.awaited] = [now + RETURN_MS, now + SETTLE_MS]
}

const PLACEHOLDER =
  '\\[(?:Pasted text #\\d+(?: \\+\\d+ lines?)?|\\.\\.\\.Truncated text #\\d+ \\+\\d+ lines\\.\\.\\.)\\]'

/** The text as it stands in the composer, on lines of its own. @param {string} text */
function standing(text) {
  const parts = text.replace(PASTED, '\0').split('\0')
  const body = parts.map((part) => part.trim().replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join(`\\s*${PLACEHOLDER}\\s*`)
  // A shell line loses its mark: the composer shows it as a mode.
  return new RegExp(`(?:^|\\n)${body.replace(/^!\s*/, '!?\\s*')}(?=\\n|$)`)
}

/** `draft` without the texts Bridge delivered; `now`: only those that may come back now.
 * @param {Returned} returned @param {string} draft @param {number} [now] */
export function withoutDelivered(returned, draft, now) {
  let rest = draft
  for (const item of [...returned.delivered]) {
    if (!rest || (now !== undefined && !mayReturn(item, now))) continue
    const found = item.text.trim() ? standing(item.text).exec(rest) : null
    if (!found) continue
    const before = rest.slice(0, found.index)
    const after = rest.slice(found.index + found[0].length)
    rest = before ? before + after : after.replace(/^\n/, '')
    returned.delivered.splice(returned.delivered.indexOf(item), 1)
  }
  return rest
}
