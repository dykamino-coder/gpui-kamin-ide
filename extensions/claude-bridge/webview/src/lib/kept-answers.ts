// What a person typed or chose in a question card, written down beside the page.
// A page that starts again gets the card back from the host and its answer from
// here. A card that went meanwhile gives its words to the chat's input.
// A connector's form is not written down: it can ask for a password.
import type { ActiveWidget, WidgetType } from '../signals/widgets'

interface Kept {
  /** The card as it was asked. Another question under the same id starts empty. */
  asked: string
  at: number
  words: string
  input: unknown
  /** The answer is on its way: its words are no draft any more. */
  sent?: boolean
}
const PREFIX = 'kbridge.card.', KEPT_MS = 7 * 24 * 60 * 60_000
const nameOf = (tabId: string, type: WidgetType, requestId: string): string => PREFIX + JSON.stringify([tabId, type, requestId])

/** What this page wrote down. Another page of the program only knows the card. */
const written = new Set<string>()

/** Enough to tell two questions apart without writing the question down. */
function print(value: unknown): string {
  const text = JSON.stringify(value)
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0
  return `${text.length}:${hash}`
}

function nameOfCard(data: ActiveWidget['data']): string | undefined {
  if (!data.tabId) return undefined
  if ('data' in data) return nameOf(data.tabId, 'askUser', data.data.requestId)
  if (!('request' in data) || !('message' in data.request)) return undefined
  const { connector, permission, toolName, requestId } = data.request
  return connector || permission || toolName === 'elicitation' ? undefined : nameOf(data.tabId, 'elicitation', requestId)
}

function read(name: string): Kept | undefined {
  try {
    const kept = JSON.parse(localStorage.getItem(name) ?? 'null') as Kept | null
    return typeof kept?.asked === 'string' && typeof kept.words === 'string' ? kept : undefined
  } catch { return undefined }
}

function write(name: string, kept: Kept | undefined): void {
  try {
    if (kept) localStorage.setItem(name, JSON.stringify(kept))
    else localStorage.removeItem(name)
  } catch (error) { console.warn('[bridge] an answer being typed is not kept over a reload', error) }
}

/** What is kept for this card. */
export function keptFor(card: object): Kept | undefined {
  const data = card as ActiveWidget['data'], name = nameOfCard(data)
  const kept = name ? read(name) : undefined
  return kept?.asked === print(data) ? kept : undefined
}

// Connector answers must stay private. Keep only a weak mark on the card,
// including answers whose local save failed. Removal releases the mark with it.
const entered = new WeakSet<object>()
export const hasAnswer = (card: object): boolean => entered.has(card)

/** `input: undefined`: nothing is entered any more. */
export function keepInput(card: object, input: unknown, words: string): void {
  if (input === undefined) entered.delete(card)
  else entered.add(card)
  const data = card as ActiveWidget['data'], name = nameOfCard(data)
  if (!name) return
  written.add(name)
  write(name, input === undefined ? undefined : { asked: print(data), at: Date.now(), words, input })
}

export const forgetKept = (tabId: string, type: WidgetType, requestId: string): void => write(nameOf(tabId, type, requestId), undefined)

/** The card got its receipt here. */
export function keptSettled(tabId: string, type: WidgetType, requestId: string): void {
  if (written.delete(nameOf(tabId, type, requestId))) forgetKept(tabId, type, requestId)
}

export function keptOnItsWay(tabId: string, type: WidgetType, requestId: string, sent: boolean): void {
  const name = nameOf(tabId, type, requestId), kept = read(name)
  if (kept) write(name, { ...kept, sent })
}

/** The words of the cards that went while no page was there to give them back.
 *  Each is handed out once. */
export function takeLeft(shown: readonly ActiveWidget[], open: (tabId: string) => boolean): { tabId: string; words: string }[] {
  const here = new Set(shown.map(card => nameOf(card.data.tabId ?? '', card.type, card.requestId)))
  let names: string[] = []
  try { names = Object.keys(localStorage).filter(name => name.startsWith(PREFIX) && !here.has(name)) } catch { /* no storage: nothing was kept */ }
  return names.flatMap(name => {
    const kept = read(name), [tabId] = JSON.parse(name.slice(PREFIX.length)) as [string]
    // The words of an answer on its way, or of a chat that is not open here, wait.
    if (kept && (kept.sent || !open(tabId)) && Date.now() - kept.at < KEPT_MS) return []
    write(name, undefined)
    return kept?.words && !kept.sent && open(tabId) ? [{ tabId, words: kept.words }] : []
  })
}