// Bridge's texts in the CLI's composer: where the CLI put them back, by its own events, and
// what the composer holds without them.
import { cutShort, lastRows, mayShow, numbers, pictured, standsLast } from './own-text.js'
import { leftComposer, RETURN_MS } from './returned-text.js'

/** @typedef {import('./returned-text.js').Returned} Returned */
/** @typedef {import('./returned-text.js').Delivered} Delivered */

/** Only what stands at this very place is ever taken out.
 * @typedef {{start: number, text: string}} Place */

/** The places after the composer changed: one moves with what was put in before it, and one the
 * person edited is theirs. @param {Place[]} places @param {string} before @param {string} after */
export function afterChange(places, before, after) {
  if (!places.length || before === after) return places
  const shorter = Math.min(before.length, after.length)
  let start = 0
  while (start < shorter && before[start] === after[start]) start++
  let same = 0
  while (same < shorter - start && before[before.length - 1 - same] === after[after.length - 1 - same]) same++
  const end = before.length - same
  const longer = after.length - before.length
  const cut = cutShort(before, after)
  return places.flatMap((place) => {
    if (end <= place.start) return [{ ...place, start: place.start + longer }]
    if (cut && place.start <= start && end <= place.start + place.text.length)
      return [{ ...place, text: after.slice(place.start, place.start + place.text.length + longer) }]
    return start >= place.start + place.text.length ? [place] : []
  })
}

/** `box` without the places, each with the row break that set it apart.
 * @param {Place[]} places @param {string} box */
export function without(places, box) {
  let rest = box
  for (const { start, text } of [...places].sort((a, b) => b.start - a.start)) {
    const before = rest.slice(0, start)
    const after = rest.slice(start + text.length)
    rest = before.endsWith('\n') ? before.slice(0, -1) + after : before + (before ? after : after.replace(/^\n/, ''))
  }
  return rest
}

const NOTE = '<!-- bridge-context hmac='

const unnumbered = (/** @type {string} */ shown) => shown.replace(/#\d+/g, '#')

/** A prompt the server typed went to the CLI: with a note, it is known again when it comes back folded.
 * @param {Returned} returned @param {{text: string, shown?: string}} item */
export function noteSent(returned, { text, shown }) {
  if (shown && text.includes(NOTE)) returned.noted = [{ text, shown: unnumbered(shown) }, ...returned.noted].slice(0, 8)
}

/** The CLI ends at an Enter on one of these words. */
const ENDS_CLI = /^\s*(?:exit|quit|:q!?|:wq!?)\s*$/i

/** The server presses Enter for this text, and the module itself puts it where Enter sends it from. It
 * stands there so that the CLI reads nothing into it: a blank in front keeps a mark (`!`) from counting,
 * one behind keeps a menu from opening. Enter cuts the last one off; where the text still differs from
 * the message, the CLI is given the message itself (transport.js).
 * @param {import('claude-code').EngineInterface} $ @param {Returned} returned @param {string} submission */
export async function fillArmed($, returned, submission) {
  const own = returned.armed
  if (own?.submission !== submission || own.shown !== undefined) return
  if (ENDS_CLI.test(own.text)) own.text += '.'
  own.filled = `${/^[\p{L}\p{N}]/u.test(own.text) ? '' : ' '}${own.text} `
  const { isFilled } = await $.prompt.fill({ text: own.filled, mode: 'replace' })
  const { text } = await $.prompt.read()
  if (!isFilled || returned.armed !== own || !showsFilled(own, text)) return
  returned.box = text
  stands(returned, text)
}

/** The box has what the module put there. @param {{filled?: string}} own @param {string} box */
const showsFilled = ({ filled }, box) => filled !== undefined && (box === filled || cutShort(filled, box))

/** The composer after a change, when a prompt with Bridge's hidden note stands there: the server knows
 * the note by its signature. `again`: its message has left the conversation (/rewind), a prompt
 * recalled from the history has not. A folded prompt does not show the note, and stays as it is; only
 * from a menu does the CLI itself put one there (`menu`), a person cannot paste into it.
 * @param {Returned} returned @param {{text: string, origin: {kind: string}}} change @param {boolean} menu */
export function carriesNote({ armed, places, noted }, { text, origin }, menu) {
  if (origin.kind !== 'engine' && origin.kind !== 'history') return undefined
  if (armed?.shown && standsLast(armed.shown, text) === 0) return undefined
  const again = origin.kind === 'engine'
  if (without(places, text).includes(NOTE)) return { text, again }
  const folded = again && menu && noted.find(({ shown }) => shown === unnumbered(text.trim()))
  return folded ? { text: folded.text, again } : undefined
}

/** The server knew these parts of `text` as its own. @param {Returned} returned
 * @param {{text: string, parts: [number, number][]}} command */
export function takeParts(returned, { text, parts }) {
  const places = parts.map(([start, end]) => ({ start, text: text.slice(start, end) }))
  returned.places.push(...afterChange(places, text, returned.box))
}

/** The armed text has come into the composer: only now does Enter send it. The CLI reads the pictures
 * of a paste first, and an Enter that comes meanwhile can be lost.
 * @param {Returned} returned @param {string} box */
function stands(returned, box) {
  if (returned.armed.shown === undefined) returned.stood = returned.armed.submission
  returned.armed.shown = box
}

/** The armed text left the composer and was not sent: it goes back to its sender, and whatever stands
 * there later is the person's, also the same words. @param {Returned} returned */
function neverSent(returned) {
  const own = returned.armed
  if (!own) return
  // The answer to a stop gives the message back itself.
  if (returned.stopping) returned.stopping(true)
  else if (own.submission) returned.back.push(own.submission)
  returned.stopping = undefined
  returned.armed = undefined
  returned.stood = undefined // no Enter for it
}

/** Ctrl+C clears the composer with the word of an Enter, but no prompt follows it. The person who
 * stopped the message hears so; should the CLI still take it, it is dropped.
 * @param {Returned} returned */
export function stopOverdue(returned) {
  const { armed: own, stopping, now } = returned
  if (!stopping || own?.gone === undefined || now - own.gone < RETURN_MS) return
  returned.stopping = () => {}
  stopping(true)
}

/** What the module has seen of the armed text. It stands there as the CLI showed it first, and once
 * it does not, a text there is the person's, also one of the same words or the same size. The CLI
 * tells of an Enter before the empty composer can be read; keys that erase a text it does not tell.
 * @param {Returned} returned @param {string} box @param {string} [change] how the CLI changed it */
export function watched(returned, box, change) {
  const own = returned.armed
  if (!own) return
  if (own.gone !== undefined) {
    // A second Enter: the first one was none (Ctrl+C), or its prompt would be here. A picture is read
    // for longer, but its number tells whose the prompt is.
    if (change === 'clear' && !pictured(own)) neverSent(returned)
    return
  }
  if (change === 'plugin' && showsFilled(own, box)) {
    if (own.shown !== undefined) own.shown = box // cut short a moment later
    return
  }
  // Only its event shows a folded paste or a picture; anything else stands there word for word.
  if (own.shown === undefined) {
    if (own.filled) return
    if (standsLast(own.text.replace(/^!/, ''), box) === 0) stands(returned, box)
  } else if (standsLast(own.shown, box) < 0) {
    if (change === 'clear') own.gone = returned.now
    else neverSent(returned)
  }
}

/** The armed text was never taken and is all the composer holds: it leaves, and one whose Enter
 * was lost goes back to its sender. `untyped`: the server never typed the `unsent` one, so the same
 * words there are the person's.
 * @param {Returned} returned @param {string} box @param {{unsent?: string, untyped?: boolean}} arm */
export function standsUntaken(returned, box, { unsent, untyped }) {
  const own = returned.armed
  if (own?.shown === undefined || own.gone !== undefined || standsLast(own.shown, box) !== 0) return
  if (untyped && own.submission === unsent) return
  returned.box = box
  returned.places = [{ start: 0, text: box }]
  if (own.submission && own.submission !== unsent) returned.back.push(own.submission)
  leftComposer(returned)
}

/** A prompt a hook refused, or Esc met in its hooks, comes back as the last rows with the numbers it
 * had. A number that is new there is a paste of the person's: then the CLI gave nothing back.
 * @param {Returned} returned @param {string} text @param {string} before */
function unread({ delivered, now }, text, before) {
  const fresh = numbers(text).filter((number) => !numbers(before).includes(number))
  for (const item of delivered) {
    if (item.phase !== 'hooks' && item.phase !== 'refused') continue
    if (item.shown === undefined || (item.until !== undefined && now > item.until)) continue
    const own = numbers(item.shown)
    const start = standsLast(item.shown, text)
    if (start >= 0 && fresh.every((number) => own.includes(number))) return [{ item, start }]
  }
  return []
}

/** The prompts of a stopped turn come back at once and into an empty composer: together they are all
 * of it. A folded one gets a new number, which no paste had before.
 * @param {Returned} returned @param {string} text @param {number} last */
function stopped({ delivered }, text, last) {
  /** @type {{item: Delivered, start: number}[]} */
  const found = []
  for (let end = text.length; end > 0;) {
    const box = text.slice(0, end)
    const item = delivered.find((sent) => {
      const { shown } = sent
      // One the module submitted never stood in the composer, and never comes there.
      if (shown === undefined || sent.phase !== 'stopped' || found.some((other) => other.item === sent)) return false
      const { tail } = lastRows(box, shown)
      return (
        mayShow(sent.text, tail) && numbers(tail).every((number) => number > last || numbers(shown).includes(number))
      )
    })
    if (!item) return []
    const { start } = lastRows(box, item.shown ?? '')
    found.push({ item, start })
    end = start - 1
  }
  return found
}

/** The composer changed other than by keys. Its own hand (`engine`) puts prompts back.
 * @param {Returned} returned @param {{text: string, origin: {kind: string}}} change */
export function boxChanged(returned, { text, origin }) {
  const { box, last, armed: own } = returned
  returned.places = afterChange(returned.places, box, text)
  returned.box = text
  returned.last = Math.max(last, ...numbers(text))
  if (origin.kind === 'engine') {
    // One after another its pictures can get their tags; a paste of the person's has other numbers.
    const more =
      own && own.gone === undefined && numbers(own.shown ?? '').every((number) => numbers(text).includes(number))
    if (more && numbers(text).length && mayShow(own.text, text, own.shown === undefined)) stands(returned, text)
  }
  watched(returned, text, origin.kind)
  if (origin.kind !== 'engine') return
  const given = unread(returned, text, box)
  const found = given.length || !returned.expecting ? given : stopped(returned, text, last)
  for (const { item, start } of found) {
    const end = Math.min(text.length, ...found.map((other) => other.start - 1).filter((at) => at > start))
    returned.places.push({ start, text: text.slice(start, end) })
    returned.delivered.splice(returned.delivered.indexOf(item), 1)
    if (item.submission && !item.turnId && item.phase !== 'refused') returned.back.push(item.submission)
  }
}
