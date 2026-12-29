// The texts Bridge gave the CLI, from the composer or the plugin's submit to the turn, and
// back. Claude Code (2.1.354, live) puts a prompt into its composer again when a hook
// refused it or Esc met it before its hooks ended: as the last rows, under what the person
// typed meanwhile. When its turn is stopped before the answer it comes back only into an
// empty composer, joined with those queued behind it, and before the module can read it.
// `prompt.change` of the origin `engine` reports each, and nothing else says that a text in the
// composer is Bridge's.
//
// Bridge shows those messages itself, so they must not stay there: the next text typed into
// the composer, or an Enter, would send them again.
import { pictured, sameText } from './own-text.js'

/** How long after its cause a text is still expected back. It comes at once; a loaded host shows it later. */
export const RETURN_MS = 5000
/** Nothing reports a prompt whose hooks Esc ended: the wait for their answer has an end too. */
const HOOKS_MS = 60_000
const KEPT = 32

/** `phase`: its hooks run, it waits for its turn, it runs, or it ended and may come back.
 * `until`: how long it may; `awaited`: until then the next text is not typed, the two would meet
 * in the composer. `shown`: how it stood there; `taken`: how the CLI took it, which its turn repeats. `joined`: the turn it was sent into; `again`: that
 * turn was stopped, and the CLI submits the prompt anew. `over`: the turn it was queued behind
 * ended, so it starts next or was read in that turn. `twin`: the person sent the same words. `stop`: drops it while its hooks run.
 * @typedef {{text: string, exact?: string, submission?: string, phase: 'hooks' | 'queued' | 'turn' | 'refused' | 'stopped', shown?: string, taken?: string, turnId?: string, joined?: string, again?: boolean, over?: boolean, twin?: boolean, until?: number, awaited?: number, stop?: () => void}} Delivered */
/** `armed`: the text the server types into the composer next, until the CLI takes it from there; `shown`:
 * how it stands there, `gone`: when the CLI said that it cleared the composer, as Enter does. `last`: the greatest number the CLI gave a paste;
 * `expecting`: a turn was stopped a moment ago, and what it gives back comes now or never.
 * `taken`: how long another one waits for that; `stopping`: told whether it was dropped, once the CLI
 * takes it. `places`: Bridge's texts to take out of the composer, which held `box` then; `back`:
 * submissions whose text came back unread; `stood`: one whose text now stands in the composer; `others`: prompts of the person on their way; `noted`: typed texts with a note, and how they stood there.
 * @typedef {{armed?: {text: string, exact?: string, filled?: string, submission?: string, shown?: string, gone?: number}, last: number, expecting: boolean, taken?: number, stopping?: (dropped: boolean) => void, back: string[], stood?: string, places: import('./composer.js').Place[], box: string, others: string[], noted: {text: string, shown: string}[], now: number, delivered: Delivered[]}} Returned */

/** @returns {Returned} */
export function createReturned() {
  return {
    armed: undefined,
    last: 0,
    expecting: false,
    back: [],
    places: [],
    box: '',
    others: [],
    noted: [],
    now: 0,
    delivered: [],
  }
}

/** The composer is free and the server types `text` next: nothing is expected back into it now.
 * @param {Returned} returned @param {{text?: string, exact?: string, submissionId?: string}} command */
export function armed(returned, { text, exact, submissionId }) {
  leftComposer(returned)
  returned.armed = text === undefined ? undefined : { text, exact, submission: submissionId }
  returned.taken = undefined
  for (const item of returned.delivered) if (item.until !== undefined) item.until = item.awaited = 0
}

/** The armed text went another way than a prompt (a command): a stop finds nothing to drop.
 * @param {Returned} returned */
export function leftComposer(returned) {
  returned.armed = undefined
  returned.stopping?.(false)
  returned.stopping = undefined
}

/** The person stopped a text the server typed. `ended` hears whether it was dropped before any turn:
 * now while its hooks run, and when the CLI takes it if it still stands in the composer.
 * @param {Returned} returned @param {string} submissionId @param {(dropped: boolean) => void} ended */
export function stopDelivered(returned, submissionId, ended) {
  if (returned.armed?.submission === submissionId) {
    const { stopping } = returned
    returned.stopping = (dropped) => {
      stopping?.(dropped)
      ended(dropped)
    }
    return
  }
  const item = returned.delivered.find((delivered) => delivered.submission === submissionId && delivered.stop)
  item?.stop?.()
  ended(item !== undefined)
}

/** The answer to a prompt the server typed: its hooks', or `drop` when the person stops it first.
 * @template T @param {Returned} returned @param {Delivered} item @param {() => T} next @param {string} drop */
export function answerOrStop(returned, item, next, drop) {
  const { stopping } = returned
  returned.stopping = undefined
  if (stopping) {
    stopping(true)
    return { drop }
  }
  return Promise.race([next(), new Promise((resolve) => (item.stop = () => resolve({ drop })))])
}

/** The next text must wait: the CLI has not taken the one before from the composer yet (it says so
 * some time after Enter, an image later still), its hooks have not answered, or it is on its way
 * back. `unsent`: the submission the server never pressed Enter on, which nothing will take.
 * @param {Returned} returned @param {{submissionId: string, unsent?: string}} next @param {number} now */
export function returning(returned, { submissionId, unsent }, now) {
  const before = returned.armed?.submission
  if (returned.armed && before !== submissionId && before !== unsent) {
    returned.taken ??= now + RETURN_MS
    if (now < returned.taken) return true
  }
  return returned.delivered.some(({ awaited }) => awaited !== undefined && now < awaited)
}

// ─── From the CLI's word on a prompt to its turn ───

/** @param {Returned} returned @param {string} text @param {string} [submission] @returns {Delivered} */
export function noteDelivered(returned, text, submission) {
  /** @type {Delivered} */
  const item = { text, submission, phase: 'hooks' }
  returned.delivered = [...returned.delivered.filter(({ over }) => !over), item].slice(-KEPT)
  return item
}

/** A prompt the CLI took from its composer: Bridge's when it is the whole text the server typed.
 * @param {Returned} returned @param {{text: string, turnId?: string | null, origin?: {kind?: string}}} prompt */
export function deliveredPrompt(returned, { text, turnId, origin }) {
  const typed = origin?.kind === 'composer'
  let item = typed
    ? returned.delivered.find(
        (sent) => sent.again && [sent.taken, sent.shown].some((own) => own?.trim() === text.trim()),
      )
    : undefined
  const own = returned.armed
  if (!item && typed && own && sameText(own.text, text, own.shown ?? '')) {
    returned.armed = undefined
    // The hooks of one typed before were given up with Esc, or the next would still wait for them.
    returned.delivered = returned.delivered.filter(
      ({ phase, again, awaited }) => phase !== 'hooks' || again || awaited === undefined,
    )
    item = noteDelivered(returned, own.text, own.submission)
    item.shown = own.filled ?? own.shown ?? text
    item.exact = own.exact
    item.taken = own.exact ?? text
  }
  if (!item) {
    // The CLI has just cleared the composer that held ours: it may be ours in a form unknown here.
    // Then nothing says that it was not sent, nor that it was.
    if (typed && own?.gone !== undefined && !pictured(own)) leftComposer(returned)
    returned.others.push(text)
    if (returned.others.length > KEPT) returned.others.shift()
    return undefined
  }
  item.phase = 'hooks'
  item.again = undefined
  item.joined = turnId ?? undefined
  item.awaited = Infinity
  return item
}

/** @param {Delivered} item @param {number} now */
export function hooksStarted(item, now) {
  if (item.awaited === Infinity) item.awaited = now + HOOKS_MS
}

/** The prompt's hooks have answered. A refused one that was typed always comes back.
 * @param {Delivered} item @param {boolean} dropped */
export function promptAnswered(item, dropped) {
  if (dropped) item.phase = 'refused'
  else if (item.phase === 'hooks') item.phase = 'queued'
  item.stop = undefined
}

/** @param {Delivered} item @param {number} now */
export function answeredAt(item, now) {
  const typed = item.awaited !== undefined
  item.until = item.phase === 'refused' ? now + RETURN_MS : undefined
  item.awaited = typed ? item.until : undefined
}

/** Esc ended the hooks (`next` throws): nothing read the prompt, and no record will say so. It comes
 * back, or the CLI submits it anew after the turn it was sent into.
 * @param {Delivered} item @param {number} now */
export function hooksCut(item, now) {
  item.stop = undefined
  if (item.phase === 'hooks') item.until = item.awaited = now + RETURN_MS
}

/** A prompt of the person starts no turn. @param {Returned} returned @param {string} text */
export function otherDropped({ others }, text) {
  const at = others.indexOf(text)
  if (at >= 0) others.splice(at, 1)
}

/** A turn begins; answers which submission it is the turn of. Prompts queued together run in one,
 * which names the last. Two of the same words, one of them the person's, cannot be told apart: then
 * it is nobody's.
 * @param {Returned} returned @param {string} turnId @param {string} [text] */
export function turnStarted(returned, turnId, text = '') {
  // The turn has the text of its prompt, blanks around it aside.
  const same = (/** @type {string} */ taken) => taken.trim() === text.trim()
  const other = returned.others.findIndex(same)
  if (other >= 0) returned.others.splice(other, 1)
  const item = returned.delivered.find((sent) => {
    if (sent.turnId || sent.phase === 'refused') return false
    return sent.taken === undefined ? sameText(sent.text, text) : same(sent.taken)
  })
  if (!item) return undefined
  if (other >= 0) {
    item.twin = true
    return undefined
  }
  for (const sent of returned.delivered.slice(0, returned.delivered.indexOf(item) + 1)) {
    if (sent !== item && (sent.turnId || (sent.phase !== 'queued' && sent.phase !== 'stopped'))) continue
    sent.phase = 'turn'
    sent.turnId = turnId
    sent.again = sent.over = sent.until = sent.awaited = undefined
  }
  return item.twin ? undefined : item.submission
}

/** Answers whether a stopped turn may give anything back: its own prompt and those queued behind it.
 * Then no text is typed until the composer has been read: what came back is known by then.
 * @param {Returned} returned @param {{turnId: string, isAborted?: boolean}} turn */
export function turnEnded(returned, { turnId, isAborted }) {
  if (!isAborted) {
    returned.delivered = returned.delivered.filter((item) => item.turnId !== turnId)
    for (const item of returned.delivered) item.over = item.phase === 'queued' || item.phase === 'stopped'
    return false
  }
  for (const item of returned.delivered) {
    if (item.phase === 'hooks' && item.joined === turnId) {
      item.again = true
      item.stop = undefined // it would end only the hooks that are gone
    }
    if (item.phase !== 'queued' && item.turnId !== turnId) continue
    item.phase = 'stopped'
    item.awaited = Infinity
    returned.expecting = true
  }
  return returned.expecting
}

/** The composer was read after a turn was stopped: what is not back yet never comes.
 * @param {Returned} returned */
export function stopRead(returned) {
  returned.expecting = false
  for (const item of returned.delivered) if (item.phase === 'stopped') item.awaited = undefined
}
