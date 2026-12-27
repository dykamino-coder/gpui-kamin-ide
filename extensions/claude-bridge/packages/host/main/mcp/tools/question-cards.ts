// The question cards of the chats (AskUserQuestion, plan approval).
// A question is the tool call itself: the call stays open until its card is
// answered, and the answer is the call's result, keyed by the card's request
// id. Every engine reaches these tools through the same Bridge MCP call, whose
// deadline is unbounded for interactive tools (server `interactive-tools.ts`).
//
// The server gives the call up when nobody was connected to its session for a
// while, or when it restarts. The person did not see that and did not withdraw
// the question: the card stays, and its answer goes to the same conversation as
// a message, which wakes the chat. An answer whose call ended before the server
// took it goes the same way.
import { randomUUID } from 'crypto'
import type { BrowserWindow, IpcMainEvent } from '@kaminide/host-compat'
import { ipcMain } from '@kaminide/host-compat'
import type { AskUserQuestionCard } from '@kamin/bridge-contracts/api-prompts'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { CALL_SESSION_ENDED } from '@kamin/bridge-contracts/call-end'
import { asked, type Asked } from '@kamin/bridge-client/transcript'

/** The chats the questions belong to. */
export interface QuestionChats {
  conversation(tabId: string): string | undefined
  /** False when the chat could not take the message now. */
  send(tabId: string, text: string, id: string, accepted?: () => void, mode?: string): boolean | Promise<boolean>
  /** The card waits without its call: `withdraw` when the chat goes on without
   *  it. Returns the end of that. */
  hold(tabId: string, requestId: string, asked: Asked, withdraw: () => void): () => void
}

interface Card {
  /** The asking tab: its answer can reach no other chat. */
  tabId: string
  plan: boolean
  /** Its call has ended: the answer is a message to the chat. */
  kept: () => boolean
  answer: (text: string) => void
  withdraw: () => void
}

export interface AskOptions {
  signal: AbortSignal | undefined
  /** The message that carries an answer after the call ended; null: none is needed. */
  message: (answer: string) => string | null | { text: string; accepted: () => void }
}

const cards = new Map<string, Card>()
let window: BrowserWindow | null = null
let chats: QuestionChats | undefined

export function openQuestionCards(win: BrowserWindow, of?: QuestionChats): void {
  window = win
  chats = of
  ipcMain.on('ask-user-response', receiveAnswer)
}

export function closeQuestionCards(): void {
  ipcMain.off('ask-user-response', receiveAnswer)
  for (const card of [...cards.values()]) card.withdraw()
  window = null
  chats = undefined
}

function receiveAnswer(_event: IpcMainEvent, requestId: string, answer: string, tabId?: string): void {
  const card = cards.get(requestId)
  if (!card) return resolved(typeof tabId === 'string' ? tabId : null, requestId)
  if (typeof tabId === 'string' && card.tabId !== tabId) return
  card.answer(typeof answer === 'string' ? answer.trim() : '')
}

/** Tells the page. A detached view drops the card with the closed tab or on its next sync. */
function tell(emit: (page: BrowserWindow['webContents']) => void): void {
  try {
    if (window && !window.isDestroyed()) emit(window.webContents)
  } catch { /* detached */ }
}

/** The receipt a card waits for: the question left this host (answered,
 *  withdrawn, or no longer known). */
const resolved = (tabId: string | null, requestId: string): void =>
  tell((page) => emitPageEvent(page, 'ask-user-resolved', tabId, { requestId }))

/** Opens an answered card again. */
const undelivered = (tabId: string, requestId: string, reason: string): void =>
  tell((page) => emitPageEvent(page, 'question-undelivered', tabId, { requestId, kind: 'askUser', reason }))

/** Takes the cards of a tab away, with receipts. */
export function cancelTabQuestions(tabId: string): void {
  for (const card of [...cards.values()]) if (card.tabId === tabId) card.withdraw()
}

export function settleSavedAnswer(tab: string, id: string): void {
  const card = cards.get(id)
  if (card?.tabId === tab && card.kept()) card.withdraw()
}

export function planWaits(tabId: string): boolean {
  return [...cards.values()].some((card) => card.plan && card.tabId === tabId && !card.kept())
}

/** Shows the card in the asking tab and waits for its answer. `null` when the
 *  call ended first. `left`: the card of a call that ended with an earlier tab. */
export function askInTab(tabId: string, card: AskUserQuestionCard, { signal, message }: AskOptions, left?: string): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null)
  // The chat went on and asks anew: nothing waits for what it asked before.
  if (!left) for (const other of [...cards.values()]) if (other.tabId === tabId && other.kept()) other.withdraw()
  const requestId = left ?? randomUUID()
  let conversation = chats?.conversation(tabId)
  return new Promise<string | null>((resolve, reject) => {
    let kept = false
    let release: (() => void) | undefined
    const keep = () => {
      kept = true
      const what = card.isPlanApproval ? asked('plan', card) : asked('question', card)
      release = chats?.hold(tabId, requestId, what, () => close(null))
    }
    const close = (answer: string | null) => {
      // An answered call is still on its way to the server: its end matters until then.
      if (answer === null) signal?.removeEventListener('abort', ended)
      if (cards.get(requestId) !== entry || !cards.delete(requestId)) return
      release?.()
      resolved(tabId, requestId)
      resolve(answer)
    }
    const sameChat = () => {
      const now = chats?.conversation(tabId)
      // A new chat can ask before it has its id.
      conversation ??= now
      return !!now && now === conversation
    }
    // The same card may be restored again after acceptance but before its removal reached disk.
    let saving = false
    const say = (answer: string, previouslyAnswered = false) => {
      if (saving) return
      const owner = chats
      const failed = () => {
        saving = false
        if (!window || owner !== chats) return
        if (previouslyAnswered && !cards.has(requestId) && sameChat()) show()
        else if (cards.get(requestId) === entry)
          undelivered(tabId, requestId, 'Could not save your answer. Please try again.')
      }
      // The tab shows another chat now: the card belongs to the one that left.
      if (owner?.conversation(tabId) && !sameChat() && !previouslyAnswered) return close(null)
      if (!owner || !sameChat()) return failed()
      const msg = message(answer)
      let applied = false
      const accepted = () => {
        if (applied || owner !== chats || !sameChat() || (!previouslyAnswered && cards.get(requestId) !== entry)) return
        applied = true
        if (msg && typeof msg !== 'string') msg.accepted()
      }
      const finish = (ok: boolean) => {
        if (!ok) return failed()
        saving = false
        if (owner !== chats || !sameChat()) return
        if (previouslyAnswered) release?.()
        else if (cards.get(requestId) !== entry) return
        if (!previouslyAnswered) close(null)
      }
      if (msg === null) return finish(true)
      saving = true
      try {
        const result = owner.send(tabId, typeof msg === 'string' ? msg : msg.text, 'ask-' + requestId, accepted, typeof msg === 'object' ? 'previous' : undefined)
        if (typeof result === 'boolean') {
          if (result) accepted()
          finish(result)
        }
        else void result.then(finish, failed).catch(failed)
      } catch { failed() }
    }
    const show = () => {
      cards.set(requestId, entry)
      emitPageEvent(window!.webContents, 'ask-user-question', tabId, { askedAt: Date.now(), ...card, requestId })
    }
    let given: string | undefined
    const answer = (text: string) => {
      if (!kept) {
        given = text
        return close(text)
      }
      say(text)
    }
    const ended = () => {
      if (signal!.reason !== CALL_SESSION_ENDED) return close(null)
      if (!sameChat()) return close(null)
      keep()
      resolve(null)
      // Answered, but the server never took it. A chat that cannot take the message asks again.
      if (given === undefined) return
      say(given, true)
    }
    const entry: Card = { tabId, plan: card.isPlanApproval === true, kept: () => kept, answer, withdraw: () => close(null) }
    signal?.addEventListener('abort', ended, { once: true })
    try {
      if (left) keep()
      // Registers first: publication can synchronously answer.
      show()
    } catch (error) {
      reject(error)
      close(null)
    }
  })
}
