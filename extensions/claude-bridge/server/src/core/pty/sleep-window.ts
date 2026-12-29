// What a client learns about a message it sent as its connection to a sleeping
// chat broke. That chat had no session, so its next opening is another one, and
// nothing of the first is left to ask. While the conversation sleeps no message
// is accepted, so its list of accepted messages stays as it was: every opening
// repeats it, and a message that is not in it did not arrive (INC-2026-0382).
import { randomUUID } from 'node:crypto'
import type { PublishedSubmissionReceipt } from '@kamin/bridge-submissions'
import type { WebSocket } from 'ws'
import type { PtySession } from '../types/pty'
import { receiptWindow } from './receipt-window'
import { sendToClient } from './session-io'
import { lastOutcomes, submissionReceiptIds } from './submission-receipts'

type Names = readonly (string | null | undefined)[]
interface SleepWindow {
  receiptWindow: string
  known: string[]
  keys: string[]
  /** The session ended with nobody there: what became of its messages, for the next opening. */
  outcomes?: PublishedSubmissionReceipt[]
  /** Its turn was cut: nothing written meanwhile may start another one by itself. */
  interrupted?: boolean
}

/** Chats asleep at one time; a forgotten one only loses the proof. */
const MAX_WINDOWS = 2000
const windows = new Map<string, SleepWindow>()

const keysOf = (tokenId: string, names: Names) =>
  names.flatMap((name) => (name ? [JSON.stringify([tokenId, name])] : []))

function forget(window: SleepWindow | undefined): void {
  for (const key of window?.keys ?? []) if (windows.get(key) === window) windows.delete(key)
}

function keep(keys: string[], window: Omit<SleepWindow, 'keys'>): SleepWindow {
  const kept = { ...window, keys: [...new Set(keys)] }
  // First what stood there, then this one: a name that repeats must not take it away again.
  for (const key of kept.keys) forget(windows.get(key))
  for (const key of kept.keys) windows.set(key, kept)
  while (windows.size > MAX_WINDOWS) forget(windows.values().next().value)
  return kept
}

/** All names a client can open this chat by. */
const chatNames = (chat: Pick<PtySession, 'conversation' | 'cliConversationId' | 'launchConfig'>): Names => [
  chat.conversation?.id,
  chat.cliConversationId,
  chat.launchConfig?.resumeConversationId,
]

/** The chat's session stops, and the chat sleeps on with the list it had. */
export function keepSleepWindow(session: PtySession): void {
  keep(keysOf(session.tokenId, chatNames(session)), {
    receiptWindow: receiptWindow(session),
    known: submissionReceiptIds(session),
  })
}

/** The same for a session that ends without its client. Its queue is closed by now, but the last receipts come
 *  while the CLI stops: the returned function takes them in. */
export function keepLeftWindow(session: PtySession, interrupted: boolean): () => void {
  const said = () => ({ known: submissionReceiptIds(session), outcomes: lastOutcomes(session) })
  const kept = keep(keysOf(session.tokenId, chatNames(session)), {
    receiptWindow: receiptWindow(session),
    interrupted,
    ...said(),
  })
  return () => void Object.assign(kept, said())
}

/** The chat takes messages from here on: absence from the list proves nothing more. */
export function endSleepWindow(
  chat: Pick<PtySession, 'tokenId' | 'conversation' | 'cliConversationId' | 'launchConfig'>,
): void {
  for (const key of keysOf(chat.tokenId, chatNames(chat))) forget(windows.get(key))
}

/** Said with every opening that is not a reattach. `asleep`: no engine starts with it. */
export function publishOpeningWindow(
  ws: WebSocket,
  opening: { tokenId: string; sessionId: string; names: Names; asleep: boolean },
): void {
  const keys = keysOf(opening.tokenId, opening.names)
  const slept = keys.map((key) => windows.get(key)).find((window) => window)
  const fresh: Omit<SleepWindow, 'keys'> = { receiptWindow: randomUUID(), known: [] }
  // Kept under these names too: the chat may wake by one this list has not had.
  const names = [...keys, ...(slept?.keys ?? [])]
  const window = opening.asleep ? keep(names, slept ?? fresh) : (slept ?? fresh)
  if (!opening.asleep) for (const key of keys) forget(windows.get(key))
  const { sessionId } = opening
  const list = ({ known, receiptWindow, interrupted }: Omit<SleepWindow, 'keys'>) =>
    sendToClient(ws, {
      type: 'session:submission',
      sessionId,
      id: '',
      known,
      receiptWindow,
      ...(interrupted ? { turnInterrupted: true } : {}),
    })
  list(window)
  if (!window.outcomes) return
  for (const outcome of window.outcomes) sendToClient(ws, { ...outcome, type: 'session:submission', sessionId })
  // Said once, to one client. The ids stay known, but under another generation: another client of the chat is
  // not told these outcomes, and must not take an absence from this list for a proof.
  if (opening.asleep) list(keep(names, { ...fresh, known: window.known }))
}
