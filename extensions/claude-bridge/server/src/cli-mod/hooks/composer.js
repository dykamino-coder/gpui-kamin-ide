// Bridge's texts in the CLI's composer: where the CLI put them back, by its own events, and
// what the composer holds without them.
import { sameNumbers, standsLast } from './own-text.js'
import { leftComposer, RETURN_MS } from './returned-text.js'

/** @typedef {import('./returned-text.js').Returned} Returned */
/** @typedef {import('./returned-text.js').Delivered} Delivered */

/** A stopped turn may give its text back or not: how long the next text waits to learn which. */
const SETTLE_MS = 500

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
  return places.flatMap((place) => {
    if (end <= place.start) return [{ ...place, start: place.start + after.length - before.length }]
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

/** The composer after a change, when a prompt with Bridge's hidden note stands there: the server knows
 * the note by its signature. `again`: its message has left the conversation (/rewind), a prompt
 * recalled from the history has not. @param {Returned} returned
 * @param {{text: string, origin: {kind: string}}} change */
export function carriesNote({ armed, places }, { text, origin }) {
  if (origin.kind !== 'engine' && origin.kind !== 'history') return undefined
  if (!without(places, text).includes(NOTE) || (armed && standsLast(armed.text, text) === 0)) return undefined
  return { text, again: origin.kind === 'engine' }
}

/** The server knew these parts of `text` as its own. @param {Returned} returned
 * @param {{text: string, parts: [number, number][]}} command */
export function takeParts(returned, { text, parts }) {
  const places = parts.map(([start, end]) => ({ start, text: text.slice(start, end) }))
  returned.places.push(...afterChange(places, text, returned.box))
}

/** The armed text was never taken and is all the composer holds: it leaves, and one whose Enter
 * was lost goes back to its sender. `untyped`: the server never typed the `unsent` one, so the same
 * words there are the person's.
 * @param {Returned} returned @param {string} box @param {{unsent?: string, untyped?: boolean}} arm */
export function standsUntaken(returned, box, { unsent, untyped }) {
  const own = returned.armed
  if (!own || (untyped && own.submission === unsent) || standsLast(own.text, box) !== 0) return
  returned.box = box
  returned.places = [{ start: 0, text: box }]
  if (own.submission && own.submission !== unsent) returned.back.push(own.submission)
  leftComposer(returned)
}

/** Nothing comes back over a draft: `box` is what the composer holds after the stop.
 * @param {Delivered[]} items @param {string} box @param {number} now */
export function stoppedAt(items, box, now) {
  const comes = !box || items.some(({ text }) => standsLast(text, box) >= 0)
  for (const item of items) {
    if (item.phase !== 'stopped') continue
    item.until = comes ? now + RETURN_MS : 0
    item.awaited = comes ? now + SETTLE_MS : 0
  }
}

/** The last text in `box` the CLI may be giving back in one of `phases`, besides those `found`.
 * @param {Returned} returned @param {string} box @param {Delivered['phase'][]} phases
 * @param {{item: Delivered, start: number}[]} [found] */
function given({ delivered, now }, box, phases, found = []) {
  for (const item of delivered) {
    if (found.some((other) => other.item === item)) continue
    if (!phases.includes(item.phase) || (item.until !== undefined && now > item.until)) continue
    const start = standsLast(item.text, box)
    if (start < 0 || (item.phase !== 'stopped' && !sameNumbers(item.shown ?? '', box.slice(start)))) continue
    return { item, start }
  }
}

/** The composer changed other than by keys. Its own hand (`engine`) puts prompts back.
 * @param {Returned} returned @param {{text: string, origin: {kind: string}}} change */
export function boxChanged(returned, { text, origin }) {
  returned.places = afterChange(returned.places, returned.box, text)
  returned.box = text
  if (origin.kind !== 'engine') return
  const own = returned.armed
  if (own && standsLast(own.text, text) === 0) own.shown ??= text
  const one = given(returned, text, ['hooks', 'refused'])
  const found = one ? [one] : []
  // Stopped ones come into an empty composer: together they are all of it.
  for (let end = text.length; !one && end > 0;) {
    const next = given(returned, text.slice(0, end), ['stopped'], found)
    if (!next) return
    found.push(next)
    end = next.start - 1
  }
  for (const { item, start } of found) {
    const end = Math.min(text.length, ...found.map((other) => other.start - 1).filter((at) => at > start))
    returned.places.push({ start, text: text.slice(start, end) })
    returned.delivered.splice(returned.delivered.indexOf(item), 1)
    if (item.submission && !item.turnId && item.phase !== 'refused') returned.back.push(item.submission)
  }
}
